const {
    GraphQLObjectType, GraphQLNonNull, GraphQLList, GraphQLString, GraphQLInt,
} = require('graphql');
const mongoose = require('mongoose');

// Mirrored by TIMELINE_PAGE_SIZE and TIMELINE_SEARCH_LIMIT in
// finadmin_ui/src/helpers/timeline.js. Keep the pairs together.
const MAX_PAGE = 100;
const DEFAULT_PAGE = 50;
const MAX_SEARCH_RESULTS = 20;

// A timeline page and its total have to come from the same filter. The generated
// findMany/allMeta pair cannot promise that: allMeta flattens `_operators` away,
// so a page narrowed by a date window or a beneficiary was counted against
// everything else. That is the same failure the Leaving list worked around, and
// it is why this is a purpose-built query rather than two composed calls.
//
// It also owns the one rule that differs by mode: Departure posts are
// administrative noise in the organisation-wide view, but a real event in a
// beneficiary's own history.
const escapeRegex = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const clamp = (value, min, max, fallback) => {
    const number = Number.isFinite(value) ? Math.trunc(value) : fallback;
    return Math.min(Math.max(number, min), max);
};

module.exports = schemaComposer => {
    const Post = mongoose.model('Post');
    const Record = mongoose.model('Record');
    const PostTC = schemaComposer.getOTC('Post');
    const RecordTC = schemaComposer.getOTC('Record');

    const TimelinePostsPayload = new GraphQLObjectType({
        name: 'TimelinePostsPayload',
        fields: {
            items: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(PostTC.getType()))) },
            total: { type: new GraphQLNonNull(GraphQLInt) },
        },
    });

    schemaComposer.Query.addFields({
        timelinePosts: {
            type: new GraphQLNonNull(TimelinePostsPayload),
            args: {
                recordId: { type: GraphQLString },
                from: { type: GraphQLString },
                to: { type: GraphQLString },
                skip: { type: GraphQLInt },
                limit: { type: GraphQLInt },
            },
            resolve: async (source, args) => {
                const now = new Date();
                // Every view ends at today unless a custom range asks for an
                // earlier end, and a post without a date is not on the timeline
                // at all. Without the upper bound a mistyped future date would
                // sit in "Last week" forever.
                const filter = { date: { $lte: now } };

                if (args.from) {
                    const from = new Date(args.from);
                    if (Number.isNaN(from.getTime())) {
                        throw new Error('Choose a valid timeline range.');
                    }
                    filter.date.$gte = from;
                }

                if (args.to) {
                    const to = new Date(args.to);
                    if (Number.isNaN(to.getTime())) {
                        throw new Error('Choose a valid timeline range.');
                    }
                    if (to < now) filter.date.$lte = to;
                }

                if (args.recordId) {
                    if (!mongoose.Types.ObjectId.isValid(args.recordId)) {
                        throw new Error('Choose a valid beneficiary.');
                    }
                    filter.recordId = args.recordId;
                } else {
                    filter.type = { $ne: 'Departure' };
                }

                const skip = Math.max(args.skip || 0, 0);
                const limit = clamp(args.limit, 1, MAX_PAGE, DEFAULT_PAGE);

                const [items, total] = await Promise.all([
                    Post.find(filter)
                        .sort({ date: -1, _id: -1 })
                        .skip(skip)
                        .limit(limit),
                    Post.countDocuments(filter),
                ]);

                return { items, total };
            },
        },

        // The search is server-side because the timeline is a discovery screen:
        // loading a client-side list of the first thousand beneficiaries would
        // silently make everyone after that unfindable. Whole documents are
        // returned so the `fullName` virtual resolves.
        searchBeneficiaries: {
            type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(RecordTC.getType()))),
            args: {
                term: { type: GraphQLString },
                limit: { type: GraphQLInt },
            },
            resolve: async (source, args) => {
                const term = String(args.term || '').trim();
                if (!term) return [];

                // Every word must match somewhere, so "abebe kebede" finds a
                // person whose first and father names split the words. A single
                // contains-regex on the full name would not: the virtual is not
                // a database field.
                const words = term.split(/\s+/).filter(Boolean);
                const filter = {
                    $and: words.map(word => {
                        const match = new RegExp(escapeRegex(word), 'i');
                        return {
                            $or: [
                                { registrationId: match },
                                { name: match },
                                { fatherName: match },
                                { gFatherName: match },
                            ],
                        };
                    }),
                };

                const limit = clamp(args.limit, 1, MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS);

                return Record.find(filter).sort({ registrationId: 1 }).limit(limit);
            },
        },
    });
};
