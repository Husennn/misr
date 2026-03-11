const archiver = require('archiver');
const fs = require('fs');
const path = require('path');

function createZip(sourceDir, outputPath) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 9 } });

    output.on('close', () => resolve(outputPath));
    archive.on('error', (err) => reject(err));

    archive.pipe(output);

    // Add the artist folder contents preserving directory structure
    archive.directory(sourceDir, path.basename(sourceDir));

    archive.finalize();
  });
}

module.exports = { createZip };
