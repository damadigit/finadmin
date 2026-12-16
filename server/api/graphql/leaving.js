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

// Attachments added after the departure has been recorded. The three fixed
// departure documents can be replaced here, while extra files and photos are
// appended to the record or to its Departure post without disturbing anything
// that was already stored.
const DepartureAttachmentInput = new GraphQLInputObjectType({
    name: 'DepartureAttachmentInput',
    fields: {
        filePath: { type: new GraphQLNonNull(GraphQLString) },
        title: { type: GraphQLString },
        type: { type: GraphQLString },
        description: { type: GraphQLString },
        date: { type: GraphQLString },
    },
});

const DepartureDocumentsInput = new GraphQLInputObjectType({
    name: 'DepartureDocumentsInput',
    fields: {
        thankYouLetter: { type: new GraphQLNonNull(GraphQLString) },
        schoolCertificate: { type: GraphQLString },
        photo: { type: GraphQLString },
    },
});

const AddDepartureAttachmentsInput = new GraphQLInputObjectType({
    name: 'AddDepartureAttachmentsInput',
    fields: {
        recordId: { type: new GraphQLNonNull(GraphQLString) },
        departureDocuments: { type: DepartureDocumentsInput },
        recordFiles: { type: new GraphQLList(new GraphQLNonNull(DepartureAttachmentInput)) },
        recordPhotos: { type: new GraphQLList(new GraphQLNonNull(DepartureAttachmentInput)) },
        postFiles: { type: new GraphQLList(new GraphQLNonNull(DepartureAttachmentInput)) },
    },
});

const DepartureAttachmentsPayload = new GraphQLObjectType({
    name: 'DepartureAttachmentsPayload',
    fields: {
        recordId: { type: GraphQLString },
        postId: { type: GraphQLString },
    },
});

const trimmed = value => String(value || '').trim();

const fileNameFromPath = filePath => String(filePath || '').split('?')[0].split(/[\\/]/).pop();

const displayName = record => `${record.name || ''} ${record.fatherName || ''} ${record.gFatherName || ''}`
    .replace(/\s+/g, ' ')
    .trim();

// The Departure post holds the three generated departure documents followed by
// any extra attachments. These helpers keep that split so replacing a departure
// document never drops attachments somebody added to the post afterwards.
const MANAGED_DEPARTURE_LABELS = ['Last photo', 'Thank-you letter', 'School certificate'];
const MANAGED_DEPARTURE_TYPES = new Set(MANAGED_DEPARTURE_LABELS);
const MANAGED_DEPARTURE_TITLES = new Set(MANAGED_DEPARTURE_LABELS);

const isManagedDepartureFile = file => Boolean(file) && (
    MANAGED_DEPARTURE_TYPES.has(file.type)
    || (!file.type && MANAGED_DEPARTURE_TITLES.has(file.title))
);

const plainFile = file => {
    if (!file) return null;
    const value = typeof file.toObject === 'function' ? file.toObject() : file;
    return {
        filePath: value.filePath,
        ...(value.type ? { type: value.type } : {}),
        ...(value.title ? { title: value.title } : {}),
        ...(value.date ? { date: value.date } : {}),
        ...(value.description ? { description: value.description } : {}),
    };
};

const departureDocumentFiles = exitInfo => {
    if (!exitInfo) return [];
    const files = [];
    if (exitInfo.photo) {
        files.push({ filePath: exitInfo.photo, title: 'Last photo', type: 'Last photo' });
    }
    if (exitInfo.thankYouLetter) {
        files.push({ filePath: exitInfo.thankYouLetter, title: 'Thank-you letter', type: 'Thank-you letter' });
    }
    if (exitInfo.schoolCertificate) {
        files.push({
            filePath: exitInfo.schoolCertificate,
            title: 'School certificate',
            type: 'School certificate',
        });
    }
    return files;
};

const extraPostFiles = files => (files || [])
    .filter(file => file && file.filePath && !isManagedDepartureFile(file))
    .map(plainFile);

const departurePostFields = (record, exitInfo) => {
    const reason = trimmed(exitInfo && exitInfo.reason);
    const remark = trimmed(exitInfo && exitInfo.remark);
    const date = (exitInfo && exitInfo.date) || record.exitDate || new Date();
    const fullName = displayName(record);
    const title = `${record.registrationId || ''} ${fullName}`.trim()
        + (reason ? ` — ${reason}` : '');
    const body = [reason ? `Reason: ${reason}` : '', remark].filter(Boolean).join('\n\n');
    return { date, title, body };
};

const normalizeAttachment = (input, { defaultType, fixedType } = {}) => {
    const filePath = trimmed(input.filePath);
    if (!filePath) {
        throw new Error('Each attachment needs an uploaded file.');
    }

    const title = trimmed(input.title) || fileNameFromPath(filePath) || 'Attachment';
    const type = fixedType || trimmed(input.type) || defaultType;
    const description = trimmed(input.description);

    let date;
    if (input.date) {
        date = new Date(input.date);
        if (Number.isNaN(date.getTime())) {
            throw new Error('Choose a valid attachment date.');
        }
    }

    return {
        filePath,
        title,
        ...(type ? { type } : {}),
        ...(date ? { date } : {}),
        ...(description ? { description } : {}),
    };
};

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

                try {
                    const existingPost = await Post.findOne({ recordId: record._id, type: 'Departure' });
                    const files = [
                        ...departureDocumentFiles(record.exitInfo),
                        ...extraPostFiles(existingPost && existingPost.files),
                    ];
                    const postFields = departurePostFields(record, record.exitInfo);

                    // One Departure post per record. The partial unique index in
                    // the Post model backs this up, so a concurrent second call
                    // cannot create a duplicate.
                    const post = await Post.findOneAndUpdate(
                        { recordId: record._id, type: 'Departure' },
                        { $set: { ...postFields, files } },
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

        // After a beneficiary has left, documents and photos sometimes arrive
        // later. This opens the departure side up to additions while the record
        // is already Discontinued: the fixed departure documents can be
        // replaced, extra files/photos can be appended to the record, and extra
        // attachments can be appended to its Departure post.
        addDepartureAttachments: {
            type: DepartureAttachmentsPayload,
            args: { record: { type: new GraphQLNonNull(AddDepartureAttachmentsInput) } },
            resolve: async (source, args, context) => {
                const input = args.record;
                const user = context && context.ctx && context.ctx.state && context.ctx.state.user;

                const record = await Record.findById(input.recordId);
                if (!record) {
                    throw new Error('No such beneficiary.');
                }
                if (record.status !== 'Discontinued') {
                    throw new Error("Record the beneficiary's departure before adding departure files.");
                }

                const recordFiles = (input.recordFiles || [])
                    .map(item => normalizeAttachment(item, { defaultType: 'Other' }));
                const recordPhotos = (input.recordPhotos || [])
                    .map(item => normalizeAttachment(item));
                const postFiles = (input.postFiles || [])
                    .map(item => normalizeAttachment(item, { fixedType: 'Attachment' }));

                let nextExitInfo;
                if (input.departureDocuments) {
                    const documents = input.departureDocuments;
                    const thankYouLetter = trimmed(documents.thankYouLetter);
                    if (!thankYouLetter) {
                        throw new Error('A thank-you letter is required.');
                    }
                    nextExitInfo = {
                        ...(record.exitInfo ? record.exitInfo.toObject() : {}),
                        thankYouLetter,
                        schoolCertificate: trimmed(documents.schoolCertificate),
                        photo: trimmed(documents.photo),
                    };
                }

                const hasWork = Boolean(input.departureDocuments)
                    || recordFiles.length > 0
                    || recordPhotos.length > 0
                    || postFiles.length > 0;
                if (!hasWork) {
                    throw new Error('Choose at least one file or photo to add.');
                }

                const previous = {
                    exitInfo: record.exitInfo ? record.exitInfo.toObject() : undefined,
                    story: record.story ? record.story.toObject() : undefined,
                    modifiedBy: record.modifiedBy,
                };

                if (nextExitInfo) {
                    record.exitInfo = nextExitInfo;
                }

                if (recordFiles.length > 0 || recordPhotos.length > 0) {
                    const story = previous.story || {};
                    if (recordFiles.length > 0) {
                        story.files = [...(story.files || []), ...recordFiles];
                    }
                    if (recordPhotos.length > 0) {
                        story.photos = [...(story.photos || []), ...recordPhotos];
                    }
                    record.story = story;
                }

                if (user && user._id) {
                    record.modifiedBy = user._id;
                }

                const existingPost = await Post.findOne({ recordId: record._id, type: 'Departure' });
                await record.save();

                const postChanged = Boolean(input.departureDocuments) || postFiles.length > 0;
                if (!postChanged) {
                    return {
                        recordId: String(record._id),
                        postId: existingPost ? String(existingPost._id) : null,
                    };
                }

                try {
                    let files;
                    if (input.departureDocuments) {
                        files = [
                            ...departureDocumentFiles(record.exitInfo),
                            ...extraPostFiles(existingPost && existingPost.files),
                        ];
                    } else {
                        files = (existingPost && existingPost.files || []).map(plainFile);
                    }
                    files.push(...postFiles);

                    let updateFields;
                    if (existingPost) {
                        updateFields = { files };
                    } else {
                        updateFields = {
                            ...departurePostFields(record, record.exitInfo || previous.exitInfo || {}),
                            files,
                        };
                    }

                    const post = await Post.findOneAndUpdate(
                        { recordId: record._id, type: 'Departure' },
                        { $set: updateFields },
                        { upsert: true, new: true, setDefaultsOnInsert: true }
                    );

                    return { recordId: String(record._id), postId: String(post._id) };
                } catch (error) {
                    record.exitInfo = previous.exitInfo;
                    record.story = previous.story;
                    record.modifiedBy = previous.modifiedBy;
                    await record.save().catch(() => {});
                    throw error;
                }
            },
        },
    });
};
