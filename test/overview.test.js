const moment = require('moment');
const db = require('./helpers/db');
const gql = require('./helpers/graphql');
const { createUser, createRecord } = require('./helpers/factories');

const OVERVIEW = `
    query Overview {
        overviewStats {
            records { total active discontinued }
            applications { total pending waiting accepted rejected }
            posts { total thisMonth }
            beneficiaryProfile {
                gender { label count }
                education { label count }
            }
        }
    }
`;

const byLabel = entries => entries.reduce((index, entry) => {
    index[entry.label] = entry.count;
    return index;
}, {});

describe('the overview statistics', () => {
    let schema;
    let Application;
    let Post;

    beforeAll(async () => {
        await db.connect();
        db.loadModels();
        schema = db.getSchema();
        Application = db.mongoose.model('Application');
        Post = db.mongoose.model('Post');
    });

    afterAll(async () => {
        await db.disconnect();
    });

    beforeEach(async () => {
        await db.clearDatabase();
        await createUser({ roles: ['handler'] });
    });

    it('counts beneficiaries by status, applications by status, posts and their profile', async () => {
        await createRecord({ registrationId: 'ET-1', name: 'A', gender: 'Male', currentEducation: { level: 'Elementary' } });
        await createRecord({ registrationId: 'ET-2', name: 'B', gender: 'Female', currentEducation: { level: 'High School' } });
        await createRecord({ registrationId: 'ET-3', name: 'C', gender: 'Female', currentEducation: { level: 'Elementary' }, status: 'Discontinued' });
        await createRecord({ registrationId: 'ET-4', name: 'D' });

        await Application.create([
            { name: 'Pending child', status: 'Pending' },
            { name: 'Waiting child', status: 'Waiting' },
            { name: 'Accepted child', status: 'Accepted' },
            { name: 'Rejected child', status: 'Rejected' },
        ]);

        const thisMonth = moment().startOf('month').add(1, 'hour').toDate();
        const lastMonth = moment().startOf('month').subtract(1, 'day').toDate();
        await Post.create([
            { title: 'This month', type: 'News', date: thisMonth },
            { title: 'Departure this month', type: 'Departure', date: thisMonth },
            { title: 'Last month', type: 'News', date: lastMonth },
        ]);

        const data = await gql.run(schema, OVERVIEW);
        const stats = data.overviewStats;

        expect(stats.records).toEqual({ total: 4, active: 3, discontinued: 1 });
        expect(stats.applications).toEqual({ total: 4, pending: 1, waiting: 1, accepted: 1, rejected: 1 });
        expect(stats.posts).toEqual({ total: 3, thisMonth: 2 });

        expect(byLabel(stats.beneficiaryProfile.gender)).toEqual({ Male: 1, Female: 2, 'Not recorded': 1 });
        expect(byLabel(stats.beneficiaryProfile.education)).toEqual({ Elementary: 2, 'High School': 1, 'Not recorded': 1 });
    });

    it('is readable by every role that can open the application', async () => {
        const sponsor = await createUser({ roles: ['sponsor'] });
        await createRecord({ registrationId: 'ET-1', name: 'A', gender: 'Male' });

        const data = await gql.run(schema, OVERVIEW, { user: sponsor });

        expect(data.overviewStats.records.total).toBe(1);
    });
});
