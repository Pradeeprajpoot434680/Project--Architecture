const fs = require('node:fs');
const { Writable } = require('node:stream');

const MAX_BYTES = 10 * 1024 * 1024;
const BACKUPS = 3;

function createRotatingFileStream(filePath) {
    let size = 0;
    try {
        size = fs.statSync(filePath).size;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }

    let destination = fs.createWriteStream(filePath, { flags: 'a' });

    function rotate() {
        for (let index = BACKUPS; index >= 1; index--) {
            const source = index === 1 ? filePath : `${filePath}.${index - 1}`;
            const target = `${filePath}.${index}`;
            try {
                if (index === BACKUPS) fs.rmSync(target, { force: true });
                fs.renameSync(source, target);
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
        }
        size = 0;
        destination = fs.createWriteStream(filePath, { flags: 'a' });
    }

    return new Writable({
        write(chunk, encoding, callback) {
            const writeChunk = () => {
                size += chunk.length;
                destination.write(chunk, callback);
            };

            if (size + chunk.length <= MAX_BYTES) {
                writeChunk();
                return;
            }

            destination.end(() => {
                try {
                    rotate();
                    writeChunk();
                } catch (error) {
                    callback(error);
                }
            });
        }
    });
}

module.exports = createRotatingFileStream;
