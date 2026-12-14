const db = require('./helpers/db');
const gql = require('./helpers/graphql');
const { createUser, createRecord } = require('./helpers/factories');

const DEPARTURE = `
    mutation recordDeparture($record: RecordDepartureInput!) {
        recordDeparture(record: $record) {
            recordId
            postId
        }
    }
`;

const THANK_YOU = '/api/files/documents/thank-you.pdf';
const CERTIFICATE = '/api/files/documents/certificate.pdf';
const PHOTO = '/api/files/photos/last-moment.jpg';

const depart = (schema, user, record, overrides = {}) => gql.run(schema, DEPARTURE, {
    user,
    variables: {
        record: {
            recordId: String(record._id),
            date: '2026-03-04T00:00:00.000Z',
            reason: 'Sponsor Ended',
            remark: 'The sponsor retired.',
            thankYouLetter: THANK_YOU,
            ...overrides,
        },
    },
});

// Recording a departure is the seam: it is the one public operation that turns
// an active beneficiary into a departed one and publishes the Departure post.
// The list itself only reads what this writes, so the behaviour that matters
// (status, leaving date, documents, exactly one post) is asserted here.
describe('recording a departure', () => {
    let schema;
    let Record;
    let Post;
    let handler;

    beforeAll(async () => {
        await db.connect();
        db.loadModels();
        schema = db.getSchema();
        Record = db.mongoose.model('Record');
        Post = db.mongoose.model('Post');
    });

    afterAll(async () => {
        await db.disconnect();
    });

    beforeEach(async () => {
        await db.clearDatabase();
        handler = await createUser({ roles: ['handler'] });
    });

    it('marks the beneficiary discontinued and records the leaving details', async () => {
        const record = await createRecord({ registrationId: 'ET-2001' });

        const data = await depart(schema, handler, record);

        const saved = await Record.findById(record._id);
        expect(saved.status).toBe('Discontinued');
        expect(saved.exitInfo.reason).toBe('Sponsor Ended');
        expect(saved.exitInfo.remark).toBe('The sponsor retired.');
        expect(saved.exitInfo.thankYouLetter).toBe(THANK_YOU);
        expect(saved.exitInfo.date.toISOString()).toBe('2026-03-04T00:00:00.000Z');
        expect(data.recordDeparture.recordId).toBe(String(record._id));
    });

    it('stores the leaving date where the list can filter on it', async () => {
        const record = await createRecord({ registrationId: 'ET-2002' });

        await depart(schema, handler, record);

        const saved = await Record.findById(record._id);
        expect(saved.exitDate.toISOString()).toBe('2026-03-04T00:00:00.000Z');
    });

    it('creates exactly one Departure post carrying the thank-you letter', async () => {
        const record = await createRecord({
            registrationId: 'ET-2003',
            name: 'Hana',
            fatherName: 'Kebede',
            gFatherName: 'Molla',
        });

        const data = await depart(schema, handler, record);

        const posts = await Post.find({ recordId: record._id });
        expect(posts).toHaveLength(1);

        const post = posts[0];
        expect(String(post._id)).toBe(data.recordDeparture.postId);
        expect(post.type).toBe('Departure');
        expect(post.date.toISOString()).toBe('2026-03-04T00:00:00.000Z');
        expect(post.title).toBe('ET-2003 Hana Kebede Molla — Sponsor Ended');
        expect(post.body).toContain('Sponsor Ended');
        expect(post.body).toContain('The sponsor retired.');
        expect(Array.from(post.files, file => file.filePath)).toEqual([THANK_YOU]);
        expect(post.files[0].title).toBe('Thank-you letter');
    });

    it('attaches the school certificate when one is supplied', async () => {
        const record = await createRecord({ registrationId: 'ET-2004' });

        await depart(schema, handler, record, { schoolCertificate: CERTIFICATE });

        const post = await Post.findOne({ recordId: record._id });
        expect(Array.from(post.files, file => file.filePath)).toEqual([THANK_YOU, CERTIFICATE]);
        expect(Array.from(post.files, file => file.title)).toEqual(['Thank-you letter', 'School certificate']);

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.schoolCertificate).toBe(CERTIFICATE);
    });

    it('keeps the last photo on the record and attaches it to the post', async () => {
        const record = await createRecord({ registrationId: 'ET-2004A' });

        await depart(schema, handler, record, { photo: PHOTO });

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.photo).toBe(PHOTO);

        const post = await Post.findOne({ recordId: record._id });
        // The photograph leads the attachments so it is the first thing the
        // post shows; the letters follow it.
        expect(Array.from(post.files, file => file.filePath)).toEqual([PHOTO, THANK_YOU]);
        expect(Array.from(post.files, file => file.title)).toEqual(['Last photo', 'Thank-you letter']);
    });

    it('does not attach a last photo when none was supplied', async () => {
        const record = await createRecord({ registrationId: 'ET-2004B' });

        await depart(schema, handler, record);

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.photo).toBeFalsy();

        const post = await Post.findOne({ recordId: record._id });
        expect(Array.from(post.files, file => file.filePath)).toEqual([THANK_YOU]);
    });

    it('removes the last photo from the post when an edit clears it', async () => {
        const record = await createRecord({ registrationId: 'ET-2004C' });

        await depart(schema, handler, record, { photo: PHOTO });
        await depart(schema, handler, record, { photo: null });

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.photo).toBeFalsy();

        const post = await Post.findOne({ recordId: record._id });
        expect(Array.from(post.files, file => file.filePath)).toEqual([THANK_YOU]);
    });

    it('refuses a departure without a thank-you letter', async () => {
        const record = await createRecord({ registrationId: 'ET-2005' });

        await expect(depart(schema, handler, record, { thankYouLetter: '' })).rejects.toThrow(/thank-you letter/i);

        const saved = await Record.findById(record._id);
        expect(saved.status).toBe('Active');
        expect(await Post.countDocuments()).toBe(0);
    });

    it('requires a termination reason when the reason is Terminated', async () => {
        const record = await createRecord({ registrationId: 'ET-2006' });

        await expect(depart(schema, handler, record, { reason: 'Terminated', remark: '' }))
            .rejects.toThrow(/termination reason/i);
    });

    it('requires a remark when the reason is Other', async () => {
        const record = await createRecord({ registrationId: 'ET-2007' });

        await expect(depart(schema, handler, record, { reason: 'Other', remark: '   ' }))
            .rejects.toThrow(/remark/i);
    });

    it('allows Sponsor Ended without remarks', async () => {
        const record = await createRecord({ registrationId: 'ET-2008' });

        await depart(schema, handler, record, { remark: '' });

        const saved = await Record.findById(record._id);
        expect(saved.status).toBe('Discontinued');
    });

    it('refuses an unknown reason', async () => {
        const record = await createRecord({ registrationId: 'ET-2009' });

        await expect(depart(schema, handler, record, { reason: 'Home Visit Result' }))
            .rejects.toThrow(/reason/i);
    });

    it('updates the existing Departure post instead of creating a second one', async () => {
        const record = await createRecord({ registrationId: 'ET-2010' });

        const first = await depart(schema, handler, record);
        const second = await depart(schema, handler, record, {
            reason: 'Terminated',
            remark: 'Completed the program.',
            schoolCertificate: CERTIFICATE,
        });

        const posts = await Post.find({ recordId: record._id });
        expect(posts).toHaveLength(1);
        expect(String(posts[0]._id)).toBe(first.recordDeparture.postId);
        expect(second.recordDeparture.postId).toBe(first.recordDeparture.postId);
        expect(posts[0].title).toBe('ET-2010 Test Father — Terminated');
        expect(Array.from(posts[0].files, file => file.filePath)).toEqual([THANK_YOU, CERTIFICATE]);

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.reason).toBe('Terminated');
    });

    it('keeps a historical leave letter when one was already recorded', async () => {
        const record = await createRecord({ registrationId: 'ET-2011' });
        record.exitInfo = { reason: 'Home Visit Result', leaveLetter: '/api/files/documents/old.pdf' };
        await record.save();

        await depart(schema, handler, record);

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.leaveLetter).toBe('/api/files/documents/old.pdf');
        expect(saved.exitInfo.thankYouLetter).toBe(THANK_YOU);
    });
});

describe('the leaving list', () => {
    let schema;
    let handler;

    const LIST = `
        query LeavingBeneficiaries($from: String, $skip: Int, $limit: Int) {
            leavingBeneficiaries(from: $from, skip: $skip, limit: $limit) {
                items {
                    id
                    registrationId
                    fullName
                    exitDate
                    exitInfo { reason }
                }
                total
            }
        }
    `;

    const list = (from, user = handler) => gql.run(schema, LIST, {
        user,
        variables: { from, skip: 0, limit: 25 },
    });

    const daysAgo = days => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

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

    it('shows only discontinued records inside the window and counts them consistently', async () => {
        const recent = await createRecord({ registrationId: 'ET-3001', name: 'Recent', fatherName: 'Child' });
        const older = await createRecord({ registrationId: 'ET-3000', name: 'Older', fatherName: 'Child' });
        await createRecord({ registrationId: 'ET-3002', name: 'Active', fatherName: 'Child' });

        await depart(schema, handler, recent, { date: daysAgo(10) });
        await depart(schema, handler, older, { date: daysAgo(400) });

        const data = await list(daysAgo(365));

        expect(data.leavingBeneficiaries.total).toBe(1);
        expect(data.leavingBeneficiaries.items.map(item => item.registrationId)).toEqual(['ET-3001']);
        expect(data.leavingBeneficiaries.items[0].fullName.trim()).toBe('Recent Child');
    });

    it('does not pull a future-dated departure into a past window', async () => {
        const future = await createRecord({ registrationId: 'ET-3020' });
        await depart(schema, handler, future, {
            date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        });

        const data = await list(daysAgo(365));

        expect(data.leavingBeneficiaries.total).toBe(0);
        expect(data.leavingBeneficiaries.items).toEqual([]);
    });

    it('includes undated legacy departures under All and still counts them', async () => {
        const recent = await createRecord({ registrationId: 'ET-3010' });
        await depart(schema, handler, recent, { date: daysAgo(10) });

        const legacy = await createRecord({ registrationId: 'ET-3011' });
        legacy.status = 'Discontinued';
        await legacy.save();

        const data = await list(null);

        expect(data.leavingBeneficiaries.total).toBe(2);
        expect(data.leavingBeneficiaries.items.map(item => item.registrationId))
            .toEqual(['ET-3010', 'ET-3011']);
        expect(data.leavingBeneficiaries.items[1].exitDate).toBeNull();
    });
});

