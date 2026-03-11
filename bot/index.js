const { Telegraf, Markup } = require('telegraf');
const path = require('path');
const fs = require('fs');
const os = require('os');
const deezer = require('./src/deezer');
const { downloadAlbumTracks, sanitize } = require('./src/downloader');
const { createZip } = require('./src/archiver');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!BOT_TOKEN) {
  console.error('Error: TELEGRAM_BOT_TOKEN environment variable is not set.');
  console.error('Usage: TELEGRAM_BOT_TOKEN=your_token node bot/index.js');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// Store pending artist selections per user
const userSessions = new Map();

// Cleanup temp directory
function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

// Format file size
function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

// /start command
bot.start((ctx) => {
  ctx.reply(
    '🎵 *Music Download Bot*\n\n' +
    'Я помогу найти и скачать все треки музыканта, упакованные в ZIP-архив с разбивкой по альбомам.\n\n' +
    '*Команды:*\n' +
    '• `/search <имя артиста>` — поиск артиста\n' +
    '• `/download <имя артиста>` — быстрый поиск и скачивание (выберет первого найденного)\n\n' +
    '*Пример:*\n' +
    '`/search Radiohead`\n' +
    '`/download Nirvana`',
    { parse_mode: 'Markdown' }
  );
});

// /help command
bot.help((ctx) => {
  ctx.reply(
    '*Как пользоваться ботом:*\n\n' +
    '1. Отправьте `/search <имя артиста>` для поиска\n' +
    '2. Выберите нужного артиста из списка\n' +
    '3. Бот скачает все треки, разобьёт по альбомам и пришлёт ZIP-архив\n\n' +
    'Структура архива:\n' +
    '```\n' +
    'Артист/\n' +
    '  Альбом (Год)/\n' +
    '    01 - Трек.mp3\n' +
    '    02 - Трек.mp3\n' +
    '```\n\n' +
    'Каждый трек имеет ID3-теги (название, артист, альбом, год, обложка).',
    { parse_mode: 'Markdown' }
  );
});

// /search command — search for artist and show selection
bot.command('search', async (ctx) => {
  const query = ctx.message.text.replace(/^\/search\s*/, '').trim();
  if (!query) {
    return ctx.reply('Укажите имя артиста. Пример: `/search Radiohead`', {
      parse_mode: 'Markdown',
    });
  }

  await ctx.reply(`🔍 Ищу артиста: *${query}*...`, { parse_mode: 'Markdown' });

  try {
    const artists = await deezer.searchArtist(query);
    if (!artists.length) {
      return ctx.reply('❌ Артист не найден. Попробуйте другой запрос.');
    }

    // Store artists in session
    userSessions.set(ctx.from.id, { artists, query });

    const buttons = artists.map((a, i) =>
      [Markup.button.callback(
        `${a.name} (${a.nb_fan ? Math.round(a.nb_fan / 1000) + 'K fans' : '?'})`,
        `select_artist_${i}`
      )]
    );

    await ctx.reply('Выберите артиста:', Markup.inlineKeyboard(buttons));
  } catch (err) {
    console.error('Search error:', err.message);
    ctx.reply('❌ Ошибка при поиске. Попробуйте позже.');
  }
});

// Handle artist selection callback
bot.action(/^select_artist_(\d+)$/, async (ctx) => {
  await ctx.answerCbQuery();

  const session = userSessions.get(ctx.from.id);
  if (!session) {
    return ctx.reply('Сессия истекла. Отправьте `/search` заново.', {
      parse_mode: 'Markdown',
    });
  }

  const index = parseInt(ctx.match[1], 10);
  const artist = session.artists[index];
  if (!artist) {
    return ctx.reply('Неверный выбор.');
  }

  userSessions.delete(ctx.from.id);
  await processArtistDownload(ctx, artist);
});

// /download command — quick search + download first result
bot.command('download', async (ctx) => {
  const query = ctx.message.text.replace(/^\/download\s*/, '').trim();
  if (!query) {
    return ctx.reply('Укажите имя артиста. Пример: `/download Nirvana`', {
      parse_mode: 'Markdown',
    });
  }

  await ctx.reply(`🔍 Ищу артиста: *${query}*...`, { parse_mode: 'Markdown' });

  try {
    const artists = await deezer.searchArtist(query);
    if (!artists.length) {
      return ctx.reply('❌ Артист не найден. Попробуйте другой запрос.');
    }

    const artist = artists[0];
    await processArtistDownload(ctx, artist);
  } catch (err) {
    console.error('Download error:', err.message);
    ctx.reply('❌ Ошибка при поиске. Попробуйте позже.');
  }
});

// Main download logic
async function processArtistDownload(ctx, artist) {
  const tmpDir = path.join(os.tmpdir(), `music_bot_${Date.now()}_${artist.id}`);
  const artistDir = path.join(tmpDir, sanitize(artist.name));

  try {
    await ctx.reply(
      `🎤 *${artist.name}*\n` +
      `Загружаю дискографию...\nЭто может занять некоторое время.`,
      { parse_mode: 'Markdown' }
    );

    // Get all albums
    const albums = await deezer.getArtistAlbums(artist.id);
    if (!albums.length) {
      cleanupDir(tmpDir);
      return ctx.reply('❌ У этого артиста не найдено альбомов.');
    }

    await ctx.reply(
      `📀 Найдено альбомов: *${albums.length}*\nНачинаю скачивание треков...`,
      { parse_mode: 'Markdown' }
    );

    let totalTracks = 0;
    let downloadedTracks = 0;
    let lastProgressMessage = null;
    let lastProgressUpdate = 0;

    // Process each album
    for (let i = 0; i < albums.length; i++) {
      const album = albums[i];
      let albumInfo;
      let tracks;

      try {
        albumInfo = await deezer.getAlbumInfo(album.id);
        tracks = await deezer.getAlbumTracks(album.id);
      } catch (err) {
        console.error(`Failed to get album ${album.title}:`, err.message);
        continue;
      }

      if (!tracks.length) continue;

      totalTracks += tracks.length;

      const results = await downloadAlbumTracks(
        tracks,
        albumInfo,
        artist.name,
        tmpDir,
        (done, total, trackTitle) => {
          downloadedTracks++;
          const now = Date.now();
          // Throttle progress updates to every 3 seconds
          if (now - lastProgressUpdate > 3000) {
            lastProgressUpdate = now;
            const progressText =
              `⏬ Скачивание...\n` +
              `Альбом ${i + 1}/${albums.length}: *${albumInfo.title}*\n` +
              `Трек: ${done}/${total}\n` +
              `Всего скачано: ${downloadedTracks}`;

            if (lastProgressMessage) {
              ctx.telegram
                .editMessageText(
                  ctx.chat.id,
                  lastProgressMessage.message_id,
                  null,
                  progressText,
                  { parse_mode: 'Markdown' }
                )
                .catch(() => {});
            } else {
              ctx
                .reply(progressText, { parse_mode: 'Markdown' })
                .then((msg) => {
                  lastProgressMessage = msg;
                })
                .catch(() => {});
            }
          }
        }
      );
    }

    if (downloadedTracks === 0) {
      cleanupDir(tmpDir);
      return ctx.reply('❌ Не удалось скачать ни одного трека.');
    }

    // Update progress
    if (lastProgressMessage) {
      await ctx.telegram
        .editMessageText(
          ctx.chat.id,
          lastProgressMessage.message_id,
          null,
          `✅ Скачано треков: *${downloadedTracks}*\n📦 Создаю ZIP-архив...`,
          { parse_mode: 'Markdown' }
        )
        .catch(() => {});
    } else {
      await ctx.reply(
        `✅ Скачано треков: *${downloadedTracks}*\n📦 Создаю ZIP-архив...`,
        { parse_mode: 'Markdown' }
      );
    }

    // Create ZIP
    const zipPath = path.join(tmpDir, `${sanitize(artist.name)}.zip`);
    await createZip(artistDir, zipPath);

    const stats = fs.statSync(zipPath);
    const fileSize = stats.size;

    // Telegram file size limit is 50MB for bots
    if (fileSize > 50 * 1024 * 1024) {
      // Split into multiple parts if too large
      await ctx.reply(
        `⚠️ Архив слишком большой (${formatSize(fileSize)}) для отправки через Telegram (лимит 50MB).\n` +
        `Отправляю по альбомам отдельными архивами...`
      );

      await sendAlbumArchivesSeparately(ctx, artist, tmpDir, artistDir);
    } else {
      await ctx.replyWithDocument(
        { source: zipPath, filename: `${sanitize(artist.name)}.zip` },
        {
          caption:
            `🎵 *${artist.name}* — полная дискография\n` +
            `📀 Альбомов: ${albums.length}\n` +
            `🎶 Треков: ${downloadedTracks}\n` +
            `📦 Размер: ${formatSize(fileSize)}`,
          parse_mode: 'Markdown',
        }
      );
    }
  } catch (err) {
    console.error('Process error:', err);
    ctx.reply('❌ Произошла ошибка при обработке. Попробуйте позже.');
  } finally {
    cleanupDir(tmpDir);
  }
}

// Send albums as separate ZIP files when total is too large
async function sendAlbumArchivesSeparately(ctx, artist, tmpDir, artistDir) {
  const artistName = sanitize(artist.name);

  try {
    const albumDirs = fs.readdirSync(artistDir).filter((f) => {
      return fs.statSync(path.join(artistDir, f)).isDirectory();
    });

    for (const albumDir of albumDirs) {
      const albumPath = path.join(artistDir, albumDir);
      const albumZipPath = path.join(tmpDir, `${artistName} - ${albumDir}.zip`);

      try {
        await createZip(albumPath, albumZipPath);
        const stats = fs.statSync(albumZipPath);

        if (stats.size > 50 * 1024 * 1024) {
          await ctx.reply(`⚠️ Альбом "${albumDir}" слишком большой, пропускаю.`);
          continue;
        }

        await ctx.replyWithDocument(
          {
            source: albumZipPath,
            filename: `${artistName} - ${albumDir}.zip`,
          },
          {
            caption: `📀 ${artistName} — ${albumDir}\n📦 ${formatSize(stats.size)}`,
          }
        );
      } catch (err) {
        console.error(`Failed to send album ${albumDir}:`, err.message);
      }
    }
  } catch (err) {
    console.error('Album split error:', err);
    ctx.reply('❌ Ошибка при отправке альбомов по отдельности.');
  }
}

// Handle plain text as search query
bot.on('text', async (ctx) => {
  const text = ctx.message.text.trim();
  if (text.startsWith('/')) return; // Ignore unknown commands

  await ctx.reply(
    `Для поиска используйте команду:\n` +
    `\`/search ${text}\`\n` +
    `или\n` +
    `\`/download ${text}\``,
    { parse_mode: 'Markdown' }
  );
});

// Error handling
bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  if (ctx) {
    ctx.reply('❌ Произошла непредвиденная ошибка.').catch(() => {});
  }
});

// Launch bot
bot
  .launch()
  .then(() => {
    console.log('🤖 Music Download Bot is running!');
    console.log('Send /start in Telegram to begin.');
  })
  .catch((err) => {
    console.error('Failed to start bot:', err.message);
    process.exit(1);
  });

// Graceful shutdown
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
