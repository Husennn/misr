const axios = require('axios');

const API_BASE = 'https://api.deezer.com';

async function searchArtist(query) {
  const { data } = await axios.get(`${API_BASE}/search/artist`, {
    params: { q: query, limit: 5 },
  });
  return data.data || [];
}

async function getArtistAlbums(artistId) {
  const albums = [];
  let url = `${API_BASE}/artist/${artistId}/albums?limit=100`;

  while (url) {
    const { data } = await axios.get(url);
    if (data.data) {
      albums.push(...data.data);
    }
    url = data.next || null;
  }

  // Filter to keep only unique album titles (prefer "album" type, then pick first)
  const seen = new Map();
  for (const album of albums) {
    const key = album.title.toLowerCase().trim();
    if (!seen.has(key)) {
      seen.set(key, album);
    } else {
      const existing = seen.get(key);
      if (album.record_type === 'album' && existing.record_type !== 'album') {
        seen.set(key, album);
      }
    }
  }

  return Array.from(seen.values());
}

async function getAlbumTracks(albumId) {
  const tracks = [];
  let url = `${API_BASE}/album/${albumId}/tracks?limit=100`;

  while (url) {
    const { data } = await axios.get(url);
    if (data.data) {
      tracks.push(...data.data);
    }
    url = data.next || null;
  }

  return tracks;
}

async function getAlbumInfo(albumId) {
  const { data } = await axios.get(`${API_BASE}/album/${albumId}`);
  return data;
}

async function getTrackInfo(trackId) {
  const { data } = await axios.get(`${API_BASE}/track/${trackId}`);
  return data;
}

module.exports = {
  searchArtist,
  getArtistAlbums,
  getAlbumTracks,
  getAlbumInfo,
  getTrackInfo,
};
