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

const ADD_ATTACHMENTS = `
    mutation addDepartureAttachments($record: AddDepartureAttachmentsInput!) {
        addDepartureAttachments(record: $record) {
            recordId
            postId
        }
    }
`;

const THANK_YOU = '/api/files/documents/thank-you.pdf';
const CERTIFICATE = '/api/files/documents/certificate.pdf';
const PHOTO = '/api/files/photos/last-moment.jpg';
const NEW_THANK_YOU = '/api/files/documents/new-thank-you.pdf';
const NEW_CERTIFICATE = '/api/files/documents/new-certificate.pdf';
const NEW_PHOTO = '/api/files/photos/new-last-moment.jpg';
const EXTRA_RECORD_FILE = '/api/files/post_attachments/leaving-certificate.pdf';
const EXTRA_RECORD_PHOTO = '/api/files/photos/at-the-gate.jpg';
const EXTRA_POST_FILE = '/api/files/post_attachments/care-package.pdf';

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

const add = (schema, user, record, overrides = {}) => gql.run(schema, ADD_ATTACHMENTS, {
    user,
    variables: {
        record: {
            recordId: String(record._id),
            ...overrides,
        },
    },
});

describe('adding files and photos after a departure', () => {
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

    it('appends extra files and photos to the beneficiary record', async () => {
        const record = await createRecord({ registrationId: 'ET-4001' });
        await depart(schema, handler, record);

        const data = await add(schema, handler, record, {
            recordFiles: [{
                filePath: EXTRA_RECORD_FILE,
                title: 'Leaving certificate',
                type: 'School Certificate',
                description: 'Final results',
            }],
            recordPhotos: [{
                filePath: EXTRA_RECORD_PHOTO,
                title: 'At the gate',
                description: 'The last morning',
            }],
        });

        expect(data.addDepartureAttachments.recordId).toBe(String(record._id));

        const saved = await Record.findById(record._id);
        expect(saved.story.files).toHaveLength(1);
        expect(saved.story.files[0].filePath).toBe(EXTRA_RECORD_FILE);
        expect(saved.story.files[0].title).toBe('Leaving certificate');
        expect(saved.story.files[0].type).toBe('School Certificate');
        expect(saved.story.files[0].description).toBe('Final results');

        expect(saved.story.photos).toHaveLength(1);
        expect(saved.story.photos[0].filePath).toBe(EXTRA_RECORD_PHOTO);
        expect(saved.story.photos[0].title).toBe('At the gate');
        expect(saved.story.photos[0].description).toBe('The last morning');

        // Extra record files stay on the record; the Departure post is left as
        // it was until something is explicitly attached to the post.
        const post = await Post.findOne({ recordId: record._id, type: 'Departure' });
        expect(Array.from(post.files, file => file.filePath)).toEqual([THANK_YOU]);
    });

    it('keeps files and photos added in earlier rounds', async () => {
        const record = await createRecord({ registrationId: 'ET-4002' });
        await depart(schema, handler, record);

        await add(schema, handler, record, {
            recordFiles: [{ filePath: EXTRA_RECORD_FILE, title: 'First file' }],
        });
        await add(schema, handler, record, {
            recordFiles: [{ filePath: '/api/files/post_attachments/second.pdf', title: 'Second file' }],
            recordPhotos: [{ filePath: EXTRA_RECORD_PHOTO, title: 'Second photo' }],
        });

        const saved = await Record.findById(record._id);
        expect(Array.from(saved.story.files, file => file.title)).toEqual(['First file', 'Second file']);
        expect(Array.from(saved.story.photos, file => file.title)).toEqual(['Second photo']);
    });

    it('replaces departure documents and updates them on the Departure post', async () => {
        const record = await createRecord({ registrationId: 'ET-4003' });
        await depart(schema, handler, record, { photo: PHOTO, schoolCertificate: CERTIFICATE, date: '2026-03-04T00:00:00.000Z' });

        // A manually edited title/body on the post is not part of the documents
        // update, so it must survive.
        await Post.updateOne(
            { recordId: record._id, type: 'Departure' },
            { $set: { title: 'Edited post title', body: 'Edited post body' } }
        );

        await add(schema, handler, record, {
            departureDocuments: {
                thankYouLetter: NEW_THANK_YOU,
                schoolCertificate: NEW_CERTIFICATE,
                photo: NEW_PHOTO,
            },
        });

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.reason).toBe('Sponsor Ended');
        expect(saved.exitInfo.remark).toBe('The sponsor retired.');
        expect(saved.exitInfo.date.toISOString()).toBe('2026-03-04T00:00:00.000Z');
        expect(saved.exitInfo.thankYouLetter).toBe(NEW_THANK_YOU);
        expect(saved.exitInfo.schoolCertificate).toBe(NEW_CERTIFICATE);
        expect(saved.exitInfo.photo).toBe(NEW_PHOTO);

        const post = await Post.findOne({ recordId: record._id, type: 'Departure' });
        expect(Array.from(post.files, file => file.filePath))
            .toEqual([NEW_PHOTO, NEW_THANK_YOU, NEW_CERTIFICATE]);
        expect(Array.from(post.files, file => file.title))
            .toEqual(['Last photo', 'Thank-you letter', 'School certificate']);
        expect(post.title).toBe('Edited post title');
        expect(post.body).toBe('Edited post body');
    });

    it('adds attachments to the Departure post and preserves them across document updates', async () => {
        const record = await createRecord({ registrationId: 'ET-4004' });
        await depart(schema, handler, record);

        await add(schema, handler, record, {
            postFiles: [{
                filePath: EXTRA_POST_FILE,
                title: 'Care package receipt',
                description: 'Handed over on the last visit',
            }],
        });

        let post = await Post.findOne({ recordId: record._id, type: 'Departure' });
        expect(Array.from(post.files, file => file.filePath)).toEqual([THANK_YOU, EXTRA_POST_FILE]);
        expect(post.files[1].title).toBe('Care package receipt');
        expect(post.files[1].description).toBe('Handed over on the last visit');
        expect(post.files[1].type).toBe('Attachment');

        await add(schema, handler, record, {
            departureDocuments: { thankYouLetter: NEW_THANK_YOU },
        });

        post = await Post.findOne({ recordId: record._id, type: 'Departure' });
        expect(Array.from(post.files, file => file.filePath)).toEqual([NEW_THANK_YOU, EXTRA_POST_FILE]);
        expect(post.files[1].title).toBe('Care package receipt');

        // A full departure edit also keeps the extra post attachment.
        await depart(schema, handler, record, {
            reason: 'Terminated',
            remark: 'Completed the program.',
            thankYouLetter: THANK_YOU,
        });
        post = await Post.findOne({ recordId: record._id, type: 'Departure' });
        expect(Array.from(post.files, file => file.filePath)).toEqual([THANK_YOU, EXTRA_POST_FILE]);
    });

    it('creates a missing Departure post for a legacy discontinued record', async () => {
        const record = await createRecord({
            registrationId: 'ET-4005',
            name: 'Hana',
            fatherName: 'Kebede',
            gFatherName: 'Molla',
            status: 'Discontinued',
            exitInfo: {
                reason: 'Sponsor Ended',
                remark: 'Left before the departure flow existed.',
                date: new Date('2025-01-10T00:00:00.000Z'),
                leaveLetter: '/api/files/documents/old-letter.pdf',
            },
        });
        expect(await Post.countDocuments({ recordId: record._id })).toBe(0);

        const data = await add(schema, handler, record, {
            postFiles: [{ filePath: EXTRA_POST_FILE, title: 'Late attachment' }],
        });

        const post = await Post.findById(data.addDepartureAttachments.postId);
        expect(post.type).toBe('Departure');
        expect(post.title).toBe('ET-4005 Hana Kebede Molla — Sponsor Ended');
        expect(post.body).toContain('Left before the departure flow existed.');
        expect(post.date.toISOString()).toBe('2025-01-10T00:00:00.000Z');
        expect(Array.from(post.files, file => file.filePath)).toEqual([EXTRA_POST_FILE]);

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.leaveLetter).toBe('/api/files/documents/old-letter.pdf');
    });

    it('refuses to add files until the beneficiary has left', async () => {
        const record = await createRecord({ registrationId: 'ET-4006' });

        await expect(add(schema, handler, record, {
            recordFiles: [{ filePath: EXTRA_RECORD_FILE, title: 'Too early' }],
        })).rejects.toThrow(/departure/i);

        const saved = await Record.findById(record._id);
        expect(saved.story).toBeUndefined();
        expect(await Post.countDocuments()).toBe(0);
    });

    it('requires a thank-you letter when the departure documents are updated', async () => {
        const record = await createRecord({ registrationId: 'ET-4007' });
        await depart(schema, handler, record);

        await expect(add(schema, handler, record, {
            departureDocuments: { thankYouLetter: '', photo: NEW_PHOTO },
        })).rejects.toThrow(/thank-you letter/i);

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.thankYouLetter).toBe(THANK_YOU);
        expect(saved.exitInfo.photo).toBeFalsy();
    });

    it('requires at least one attachment to do anything', async () => {
        const record = await createRecord({ registrationId: 'ET-4008' });
        await depart(schema, handler, record);

        await expect(add(schema, handler, record)).rejects.toThrow(/at least one/i);
    });

    it('is available to every role that can open beneficiary records', async () => {
        const finance = await createUser({ roles: ['finance'] });
        const record = await createRecord({ registrationId: 'ET-4009' });
        await depart(schema, handler, record);

        await add(schema, finance, record, {
            recordFiles: [{ filePath: EXTRA_RECORD_FILE, title: 'Added by finance' }],
        });

        const saved = await Record.findById(record._id);
        expect(saved.story.files[0].filePath).toBe(EXTRA_RECORD_FILE);
        expect(String(saved.modifiedBy)).toBe(String(finance._id));
    });

    it('rolls the record back if the Departure post cannot be saved', async () => {
        const record = await createRecord({ registrationId: 'ET-4010' });
        await depart(schema, handler, record);

        const spy = jest.spyOn(Post, 'findOneAndUpdate').mockRejectedValueOnce(new Error('post write failed'));
        try {
            await expect(add(schema, handler, record, {
                departureDocuments: { thankYouLetter: NEW_THANK_YOU, photo: NEW_PHOTO },
                recordFiles: [{ filePath: EXTRA_RECORD_FILE, title: 'Should roll back' }],
            })).rejects.toThrow(/post write failed/);
        } finally {
            spy.mockRestore();
        }

        const saved = await Record.findById(record._id);
        expect(saved.exitInfo.thankYouLetter).toBe(THANK_YOU);
        expect(saved.exitInfo.photo).toBeFalsy();
        expect(saved.story).toBeUndefined();
    });
});
