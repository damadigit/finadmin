const {
    GraphQLObjectType, GraphQLNonNull, GraphQLList, GraphQLInt, GraphQLString,
} = require('graphql');
const mongoose = require('mongoose');
const moment = require('moment');

// The home page's numbers, in one query. Every figure counts the same
// collections the corresponding list screens do, so the widgets and the lists
// cannot tell different stories.
//
// No finance data here on purpose: the overview is the landing page for every
// role, and the allowance and payment tables are guarded elsewhere.
const DistributionEntry = new GraphQLObjectType({
    name: 'OverviewDistributionEntry',
    fields: {
        label: { type: new GraphQLNonNull(GraphQLString) },
        count: { type: new GraphQLNonNull(GraphQLInt) },
    },
});

const RecordStats = new GraphQLObjectType({
    name: 'OverviewRecordStats',
    fields: {
        total: { type: new GraphQLNonNull(GraphQLInt) },
        active: { type: new GraphQLNonNull(GraphQLInt) },
        discontinued: { type: new GraphQLNonNull(GraphQLInt) },
    },
});

const ApplicationStats = new GraphQLObjectType({
    name: 'OverviewApplicationStats',
    fields: {
        total: { type: new GraphQLNonNull(GraphQLInt) },
        pending: { type: new GraphQLNonNull(GraphQLInt) },
        waiting: { type: new GraphQLNonNull(GraphQLInt) },
        accepted: { type: new GraphQLNonNull(GraphQLInt) },
        rejected: { type: new GraphQLNonNull(GraphQLInt) },
    },
});

const PostStats = new GraphQLObjectType({
    name: 'OverviewPostStats',
    fields: {
        total: { type: new GraphQLNonNull(GraphQLInt) },
        thisMonth: { type: new GraphQLNonNull(GraphQLInt) },
    },
});

const BeneficiaryProfile = new GraphQLObjectType({
    name: 'OverviewBeneficiaryProfile',
    fields: {
        gender: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(DistributionEntry))) },
        education: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(DistributionEntry))) },
    },
});

const OverviewStats = new GraphQLObjectType({
    name: 'OverviewStats',
    fields: {
        records: { type: new GraphQLNonNull(RecordStats) },
        applications: { type: new GraphQLNonNull(ApplicationStats) },
        posts: { type: new GraphQLNonNull(PostStats) },
        beneficiaryProfile: { type: new GraphQLNonNull(BeneficiaryProfile) },
    },
});

// Grouping in the database rather than loading every record, and a stable order
// so the bars do not jump between refreshes: most common first, then by label.
const distribution = async (collection, field) => {
    const rows = await collection.aggregate([
        { $group: { _id: `$${field}`, count: { $sum: 1 } } },
    ]);

    return rows
        .map(row => ({
            label: row._id || 'Not recorded',
            count: row.count,
        }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};

module.exports = schemaComposer => {
    const Record = mongoose.model('Record');
    const Application = mongoose.model('Application');
    const Post = mongoose.model('Post');

    schemaComposer.Query.addFields({
        overviewStats: {
            type: new GraphQLNonNull(OverviewStats),
            resolve: async () => {
                const now = new Date();
                const monthStart = moment().startOf('month').toDate();

                const [
                    recordsTotal,
                    recordsActive,
                    recordsDiscontinued,
                    applicationsTotal,
                    applicationsPending,
                    applicationsWaiting,
                    applicationsAccepted,
                    applicationsRejected,
                    postsTotal,
                    postsThisMonth,
                    gender,
                    education,
                ] = await Promise.all([
                    Record.countDocuments({}),
                    Record.countDocuments({ status: 'Active' }),
                    Record.countDocuments({ status: 'Discontinued' }),
                    Application.countDocuments({}),
                    Application.countDocuments({ status: 'Pending' }),
                    Application.countDocuments({ status: 'Waiting' }),
                    Application.countDocuments({ status: 'Accepted' }),
                    Application.countDocuments({ status: 'Rejected' }),
                    Post.countDocuments({}),
                    Post.countDocuments({ date: { $gte: monthStart, $lte: now } }),
                    distribution(Record, 'gender'),
                    distribution(Record, 'currentEducation.level'),
                ]);

                return {
                    records: {
                        total: recordsTotal,
                        active: recordsActive,
                        discontinued: recordsDiscontinued,
                    },
                    applications: {
                        total: applicationsTotal,
                        pending: applicationsPending,
                        waiting: applicationsWaiting,
                        accepted: applicationsAccepted,
                        rejected: applicationsRejected,
                    },
                    posts: {
                        total: postsTotal,
                        thisMonth: postsThisMonth,
                    },
                    beneficiaryProfile: { gender, education },
                };
            },
        },
    });
};
