const {
    GraphQLObjectType, GraphQLInputObjectType, GraphQLNonNull, GraphQLList,
    GraphQLString, GraphQLInt,
} = require('graphql');
const mongoose = require('mongoose');

// Recording a departure is one operation, not two CRUD calls: the beneficiary's
// status, the leaving details and the Departure post are a single fact. Doing it
// in the interface would leave a window where the record says "left" and the
// post that is supposed to carry the letters does not exist. This resolver owns
// both writes and rolls the record back if the post cannot be written.
// The three reasons agreed for a departure. This mirrors LEAVING_REASONS in
// finadmin_ui/src/helpers/leaving.js, which the form uses; this side is the one
// that enforces the rules, so keep the two lists together.
const REASONS = {
    Terminated: { remarkRequired: true },
    'Sponsor Ended': { remarkRequired: false },
    Other: { remarkRequired: true },
};

const RecordDepartureInput = new GraphQLInputObjectType({
    name: 'RecordDepartureInput',
    fields: {
        recordId: { type: new GraphQLNonNull(GraphQLString) },
        date: { type: new GraphQLNonNull(GraphQLString) },
        reason: { type: new GraphQLNonNull(GraphQLString) },
        remark: { type: GraphQLString },
        thankYouLetter: { type: new GraphQLNonNull(GraphQLString) },
        schoolCertificate: { type: GraphQLString },
        // Optional: the last photograph taken of the beneficiary before they
        // leave. It is attached to the Departure post as well as kept on the
        // record, so the post is a complete record of the departure.
        photo: { type: GraphQLString },
    },
});

const RecordDeparturePayload = new GraphQLObjectType({
    name: 'RecordDeparturePayload',
    fields: {
        recordId: { type: GraphQLString },
        postId: { type: GraphQLString },
    },
});

const trimmed = value => String(value || '').trim();

const displayName = record => `${record.name || ''} ${record.fatherName || ''} ${record.gFatherName || ''}`
    .replace(/\s+/g, ' ')
    .trim();

module.exports = schemaComposer => {
    const Record = mongoose.model('Record');
    const Post = mongoose.model('Post');
    const RecordTC = schemaComposer.getOTC('Record');

    const LeavingBeneficiariesPayload = new GraphQLObjectType({
        name: 'LeavingBeneficiariesPayload',
        fields: {
            items: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(RecordTC.getType()))) },
            total: { type: new GraphQLNonNull(GraphQLInt) },
        },
    });

    schemaComposer.Query.addFields({
        // The Leaving list needs a date window and a total that agree with each
        // other. The generated findMany/meta pair does not: its meta resolver
        // ignores `_operators`, so it reported every discontinued record while
        // the rows were narrowed to the window. It also projects only the fields
        // named in the query, which empties the fullName virtual. Counting and
        // finding from the same filter here fixes both.
        leavingBeneficiaries: {
            type: LeavingBeneficiariesPayload,
            args: {
                from: { type: GraphQLString },
                skip: { type: GraphQLInt },
                limit: { type: GraphQLInt },
            },
            resolve: async (source, args) => {
                const filter = { status: 'Discontinued' };

                if (args.from) {
                    const from = new Date(args.from);
                    if (Number.isNaN(from.getTime())) {
                        throw new Error('Choose a valid leaving window.');
                    }
                    // A departure cannot be in the future, so the window has an
                    // upper bound as well as a start. Without it a mistyped
                    // future date would sit in "Last 30 days" forever.
                    filter.exitDate = { $gte: from, $lte: new Date() };
                }

                const skip = Math.max(args.skip || 0, 0);
                const limit = Math.min(Math.max(args.limit || 25, 1), 100);

                const [items, total] = await Promise.all([
                    Record.find(filter)
                        .sort({ exitDate: -1, registrationId: -1 })
                        .skip(skip)
                        .limit(limit),
                    Record.countDocuments(filter),
                ]);

                return { items, total };
            },
        },
    });

    schemaComposer.Mutation.addFields({
        // Same access as the record update it replaces: every role that can open
        // a beneficiary record can record a departure. The role boundary for
        // editing records is enforced by the interface, as it was for the old
        // Discontinue Sponsorship dialog.
        recordDeparture: {
            type: RecordDeparturePayload,
            args: { record: { type: new GraphQLNonNull(RecordDepartureInput) } },
            resolve: async (source, args, context) => {
                const input = args.record;
                const user = context && context.ctx && context.ctx.state && context.ctx.state.user;

                const reason = trimmed(input.reason);
                const rule = REASONS[reason];
                if (!rule) {
                    throw new Error('Choose a valid leaving reason.');
                }

                const remark = trimmed(input.remark);
                if (rule.remarkRequired && !remark) {
                    throw new Error(reason === 'Terminated'
                        ? 'A termination reason is required.'
                        : 'A remark is required for this reason.');
                }

                const thankYouLetter = trimmed(input.thankYouLetter);
                if (!thankYouLetter) {
                    throw new Error('A thank-you letter is required.');
                }

                const date = new Date(input.date);
                if (Number.isNaN(date.getTime())) {
                    throw new Error('Choose a valid leaving date.');
                }

                const record = await Record.findById(input.recordId);
                if (!record) {
                    throw new Error('No such beneficiary.');
                }

                // Captured so a failed post write can put the beneficiary back
                // exactly as they were rather than half-departed.
                const previous = {
                    status: record.status,
                    exitInfo: record.exitInfo ? record.exitInfo.toObject() : undefined,
                    exitDate: record.exitDate,
                    modifiedBy: record.modifiedBy,
                };

                const schoolCertificate = trimmed(input.schoolCertificate);
                const photo = trimmed(input.photo);
                record.status = 'Discontinued';
                record.exitInfo = {
                    ...(previous.exitInfo || {}),
                    reason,
                    remark,
                    date,
                    thankYouLetter,
                    schoolCertificate,
                    photo,
                };
                record.exitDate = date;
                if (user && user._id) {
                    record.modifiedBy = user._id;
                }

                await record.save();

                const files = [];
                if (photo) {
                    files.push({ filePath: photo, title: 'Last photo' });
                }
                files.push({ filePath: thankYouLetter, title: 'Thank-you letter' });
                if (schoolCertificate) {
                    files.push({ filePath: schoolCertificate, title: 'School certificate' });
                }

                const fullName = displayName(record);
                const title = `${record.registrationId || ''} ${fullName}`.trim() + ` — ${reason}`;
                const body = [`Reason: ${reason}`, remark].filter(Boolean).join('\n\n');

                try {
                    // One Departure post per record. The partial unique index in
                    // the Post model backs this up, so a concurrent second call
                    // cannot create a duplicate.
                    const post = await Post.findOneAndUpdate(
                        { recordId: record._id, type: 'Departure' },
                        { $set: { date, title, body, files } },
                        { upsert: true, new: true, setDefaultsOnInsert: true }
                    );

                    return { recordId: String(record._id), postId: String(post._id) };
                } catch (error) {
                    record.status = previous.status;
                    record.exitInfo = previous.exitInfo;
                    record.exitDate = previous.exitDate;
                    record.modifiedBy = previous.modifiedBy;
                    await record.save().catch(() => {});
                    throw error;
                }
            },
        },
    });
};
