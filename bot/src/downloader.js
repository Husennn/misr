const axios = require('axios');
const fs = require('fs');
const path = require('path');
const NodeID3 = require('node-id3');

function sanitize(name) {
  return name.replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, ' ').trim();
}

async function downloadTrack(track, albumInfo, artistName, outputDir) {
  const previewUrl = track.preview;
  if (!previewUrl) {
    return null;
  }

  const albumTitle = sanitize(albumInfo.title || 'Unknown Album');
  const releaseYear = albumInfo.release_date
    ? albumInfo.release_date.split('-')[0]
    : 'Unknown';
  const albumFolder = `${albumTitle} (${releaseYear})`;
  const artistFolder = sanitize(artistName);

  const dir = path.join(outputDir, artistFolder, albumFolder);
  fs.mkdirSync(dir, { recursive: true });

  const trackNum = String(track.track_position || 0).padStart(2, '0');
  const trackTitle = sanitize(track.title || 'Unknown');
  const fileName = `${trackNum} - ${trackTitle}.mp3`;
  const filePath = path.join(dir, fileName);

  const response = await axios.get(previewUrl, {
    responseType: 'arraybuffer',
    timeout: 30000,
  });

  fs.writeFileSync(filePath, response.data);

  // Write ID3 tags
  const tags = {
    title: track.title,
    artist: artistName,
    album: albumInfo.title,
    year: releaseYear,
    trackNumber: String(track.track_position || 0),
  };

  // Try to embed album cover
  if (albumInfo.cover_big || albumInfo.cover_medium) {
    try {
      const coverUrl = albumInfo.cover_big || albumInfo.cover_medium;
      const coverResponse = await axios.get(coverUrl, {
        responseType: 'arraybuffer',
        timeout: 15000,
      });
      tags.image = {
        mime: 'image/jpeg',
        type: { id: 3, name: 'front cover' },
        description: 'Cover',
        imageBuffer: Buffer.from(coverResponse.data),
      };
    } catch {
      // Cover download failed, skip it
    }
  }

  NodeID3.write(tags, filePath);

  return filePath;
}

async function downloadAlbumTracks(tracks, albumInfo, artistName, outputDir, onProgress) {
  const results = [];
  let downloaded = 0;

  for (const track of tracks) {
    try {
      const filePath = await downloadTrack(track, albumInfo, artistName, outputDir);
      if (filePath) {
        results.push(filePath);
      }
    } catch (err) {
      // Skip failed tracks silently
    }
    downloaded++;
    if (onProgress) {
      onProgress(downloaded, tracks.length, track.title);
    }
  }

  return results;
}

module.exports = {
  downloadTrack,
  downloadAlbumTracks,
  sanitize,
};
