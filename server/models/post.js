const mongoose = require('mongoose');
const Schema = mongoose.Schema;
const moment = require('moment')
const {FileSchema} = require("./schemas");
const PostSchema = new Schema({
    date: {
        type: Date,
        default: new Date(),
        index: true
    },
    recordId: { type: Schema.Types.ObjectId, ref: 'Record', index: true },
    body: String,
    title: {
        type: String,
        index: true
    },
    type:String,
    files: [FileSchema]


})

// A record has exactly one Departure post. The partial filter leaves every other
// post type free to repeat (a beneficiary can have several News or Certificate
// posts), while making a second Departure post for the same record impossible.
PostSchema.index(
    { recordId: 1 },
    { unique: true, partialFilterExpression: { type: 'Departure' } }
)

module.exports = mongoose.model('Post', PostSchema);
