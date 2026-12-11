const db = require('./helpers/db');
const gql = require('./helpers/graphql');
const { createUser, createRecord } = require('./helpers/factories');

const TIMELINE = `
    query Timeline($recordId: String, $from: String, $to: String, $skip: Int, $limit: Int) {
        timelinePosts(recordId: $recordId, from: $from, to: $to, skip: $skip, limit: $limit) {
            total
            items {
                id
                recordId
                type
                title
                date
            }
        }
    }
`;

const daysAgo = days => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

describe('the timeline query', () => {
    let schema;
    let Post;
    let handler;

    const createPost = overrides => Post.create({
        title: 'A post',
        type: 'News',
        body: '<p>Something happened.</p>',
        date: daysAgo(1),
        ...overrides,
    });

    beforeAll(async () => {
        await db.connect();
        db.loadModels();
        schema = db.getSchema();
        Post = db.mongoose.model('Post');
    });

    afterAll(async () => {
        await db.disconnect();
    });

    beforeEach(async () => {
        await db.clearDatabase();
        handler = await createUser({ roles: ['handler'] });
    });

    // The page and the count are one seam: the Leaving list was broken because
    // the generated meta resolver ignored the filter the rows used. Asserting
    // them together prevents that class of drift.
    it('returns the newest posts first with a total counted from the same filter', async () => {
        const record = await createRecord({ name: 'Abebe' });
        await createPost({ recordId: record._id, title: 'Older', date: daysAgo(10) });
        await createPost({ recordId: record._id, title: 'Newer', date: daysAgo(2) });

        const data = await gql.run(schema, TIMELINE, {
            user: handler,
            variables: { from: daysAgo(30).toISOString(), limit: 1 },
        });

        expect(data.timelinePosts.total).toBe(2);
        expect(data.timelinePosts.items).toHaveLength(1);
        expect(data.timelinePosts.items[0].title).toBe('Newer');
    });

    it('keeps the window between its start and today, and drops undated posts', async () => {
        const record = await createRecord();
        await createPost({ recordId: record._id, title: 'Inside', date: daysAgo(3) });
        await createPost({ recordId: record._id, title: 'Before', date: daysAgo(45) });
        await createPost({ recordId: record._id, title: 'Tomorrow', date: daysAgo(-1) });

        const undated = await createPost({ recordId: record._id, title: 'Undated' });
        await Post.updateOne({ _id: undated._id }, { $unset: { date: 1 } });

        const data = await gql.run(schema, TIMELINE, {
            user: handler,
            variables: { from: daysAgo(30).toISOString() },
        });

        expect(data.timelinePosts.items.map(item => item.title)).toEqual(['Inside']);
        expect(data.timelinePosts.total).toBe(1);
    });

    it('ends a custom window at the chosen day instead of today', async () => {
        const record = await createRecord({ name: 'Abebe' });
        await createPost({ recordId: record._id, title: 'Inside', date: daysAgo(20) });
        await createPost({ recordId: record._id, title: 'After the window', date: daysAgo(5) });

        const data = await gql.run(schema, TIMELINE, {
            user: handler,
            variables: {
                from: daysAgo(30).toISOString(),
                to: daysAgo(10).toISOString(),
            },
        });

        expect(data.timelinePosts.items.map(item => item.title)).toEqual(['Inside']);
        expect(data.timelinePosts.total).toBe(1);
    });

    it('leaves Departure out of the organisation-wide view but keeps it for a beneficiary', async () => {
        const record = await createRecord();
        await createPost({ recordId: record._id, title: 'News', type: 'News', date: daysAgo(2) });
        await createPost({ recordId: record._id, title: 'Departure', type: 'Departure', date: daysAgo(3) });

        const global = await gql.run(schema, TIMELINE, { user: handler, variables: {} });
        const personal = await gql.run(schema, TIMELINE, {
            user: handler,
            variables: { recordId: String(record._id) },
        });

        expect(global.timelinePosts.items.map(item => item.title)).toEqual(['News']);
        expect(global.timelinePosts.total).toBe(1);
        expect(personal.timelinePosts.items.map(item => item.title)).toEqual(['News', 'Departure']);
        expect(personal.timelinePosts.total).toBe(2);
    });

    it('filters a beneficiary timeline by recordId and nothing else', async () => {
        const abebe = await createRecord({ name: 'Abebe' });
        const kebede = await createRecord({ name: 'Kebede' });
        await createPost({ recordId: abebe._id, title: 'About Abebe', body: '<p>Kebede was there too.</p>' });
        await createPost({ recordId: kebede._id, title: 'About Kebede' });

        const data = await gql.run(schema, TIMELINE, {
            user: handler,
            variables: { recordId: String(abebe._id) },
        });

        expect(data.timelinePosts.items.map(item => item.title)).toEqual(['About Abebe']);
        expect(data.timelinePosts.total).toBe(1);
    });

    it('clamps the page size and skip to usable bounds', async () => {
        const record = await createRecord();
        await createPost({ recordId: record._id, title: 'Only' });

        const data = await gql.run(schema, TIMELINE, {
            user: handler,
            variables: { limit: 9999, skip: -5 },
        });

        expect(data.timelinePosts.items).toHaveLength(1);
    });
});

describe('searching beneficiaries', () => {
    let schema;
    let handler;

    const SEARCH = `
        query Search($term: String, $limit: Int) {
            searchBeneficiaries(term: $term, limit: $limit) {
                id
                registrationId
                fullName
            }
        }
    `;

    beforeAll(async () => {
        await db.connect();
        db.loadModels();
        schema = db.getSchema();
    });

    afterAll(async () => {
        await db.disconnect();
    });

    beforeEach(async () => {
        await db.clearDatabase();
        handler = await createUser({ roles: ['handler'] });
    });

    it('matches registration IDs and name words split across fields', async () => {
        await createRecord({ registrationId: 'ET-1001', name: 'Abebe', fatherName: 'Kebede' });
        await createRecord({ registrationId: 'ET-1002', name: 'Kebede', fatherName: 'Abebe' });

        const byId = await gql.run(schema, SEARCH, { user: handler, variables: { term: 'et-1001' } });
        const byWords = await gql.run(schema, SEARCH, { user: handler, variables: { term: 'abebe kebede' } });

        expect(byId.searchBeneficiaries.map(r => r.registrationId)).toEqual(['ET-1001']);
        expect(byWords.searchBeneficiaries.map(r => r.id)).toHaveLength(2);
        expect(byWords.searchBeneficiaries[0].fullName).toContain('Abebe');
    });

    it('treats regex characters as text and returns nothing for an empty term', async () => {
        await createRecord({ registrationId: 'ET.1003', name: 'A.*B' });
        await createRecord({ registrationId: 'ET-1004', name: 'Other' });

        const literal = await gql.run(schema, SEARCH, { user: handler, variables: { term: 'ET.1003' } });
        const regex = await gql.run(schema, SEARCH, { user: handler, variables: { term: '.*' } });
        const empty = await gql.run(schema, SEARCH, { user: handler, variables: { term: '  ' } });

        expect(literal.searchBeneficiaries.map(r => r.registrationId)).toEqual(['ET.1003']);
        expect(regex.searchBeneficiaries.map(r => r.registrationId)).toEqual(['ET.1003']);
        expect(empty.searchBeneficiaries).toEqual([]);
    });

    it('returns at most twenty results', async () => {
        for (let i = 0; i < 25; i += 1) {
            await createRecord({ name: `Common ${i}` });
        }

        const data = await gql.run(schema, SEARCH, { user: handler, variables: { term: 'common' } });

        expect(data.searchBeneficiaries).toHaveLength(20);
    });
});
