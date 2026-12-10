// One-time backfill for the Leaving list.
//
// exitDate is the indexed top-level field the list filters on. Records that left
// before it existed only carry exitInfo.date, so they would be missing from the
// date windows until this runs. Safe to run more than once.
//
//   MONGOLAB_URI="mongodb://..." node scripts/backfillExitDates.js

const path = require('path');
const mongoose = require('mongoose');

process.chdir(path.join(__dirname, '..'));

const MONGO_URI = process.env.MONGOLAB_URI;

if (!MONGO_URI) {
    console.error('MONGOLAB_URI is not set. Refusing to guess a database.');
    process.exit(1);
}

async function main() {
    await mongoose.connect(MONGO_URI, {
        useNewUrlParser: true,
        useUnifiedTopology: true,
    });

    require('../server/models')();
    const Record = mongoose.model('Record');

    const records = await Record.find({
        status: 'Discontinued',
        'exitInfo.date': { $exists: true },
    });
    let updated = 0;

    for (const record of records) {
        const date = record.exitInfo && record.exitInfo.date;
        if (!date) continue;
        if (record.exitDate && record.exitDate.getTime() === date.getTime()) continue;

        // updateOne rather than save: the save hook also stamps homeId and can
        // change an application's status, which a date backfill must not do.
        await Record.updateOne({ _id: record._id }, { $set: { exitDate: date } });
        updated += 1;
    }

    console.log(`Scanned ${records.length} departure(s); set exitDate on ${updated}.`);
    await mongoose.disconnect();
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
