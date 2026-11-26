const fs = require('fs');
const axios = require('axios');

// === НАСТРОЙКИ ===
const ACCESS_TOKEN = 'ВАШ_ДОЛГОЖИВУЩИЙ_ТОКЕН_THREADS';
const USER_ID = 'ВАШ_THREADS_USER_ID';

const POSTS_FILE = './posts.json';
const QUEUE_FILE = './queue.json';
const LOG_FILE = './bot.log';

const TIMEZONE = 'Europe/Minsk';       // Привязка к минскому времени
const START_HOUR = 7;                  // Разрешенное окно: с 07:00 до 00:00 (00:01–06:59 спим)
const POST_LIFETIME_HOURS = 4;         // Через сколько часов удалять опубликованный пост
const PAUSE_BETWEEN_CYCLES_HOURS = 5;  // Базовая пауза между сериями (в часах)

let isTokenValid = true;

// Получение текущих часов и минут в целевом часовом поясе
function getLocalTimeParts() {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(new Date());
  const hour = parseInt(parts.find(p => p.type === 'hour').value, 10);
  const minute = parseInt(parts.find(p => p.type === 'minute').value, 10);
  return { hour: hour === 24 ? 0 : hour, minute };
}

function log(message) {
  const now = new Date().toLocaleString('ru-RU', { timeZone: TIMEZONE });
  const line = `[${now}] ${message}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + '\n');
}

// Проверка окна: разрешено с 07:00 до 00:00 включительно. С 00:01 до 06:59 — запрещено.
function isAllowedTime() {
  const { hour, minute } = getLocalTimeParts();
  if (hour >= START_HOUR) return true;
  if (hour === 0 && minute === 0) return true;
  return false;
}

// Расчет времени сна до 07:00 утра + случайный сдвиг 1–7 минут
function getMsUntilMorning() {
  const { hour, minute } = getLocalTimeParts();
  const currentTotalMinutes = hour * 60 + minute;
  const targetTotalMinutes = START_HOUR * 60;

  let diffMinutes = targetTotalMinutes - currentTotalMinutes;
  if (diffMinutes <= 0) {
    diffMinutes += 24 * 60;
  }

  const randomOffsetMs =
    (Math.floor(Math.random() * 7) + 1) * 60 * 1000 +
    Math.floor(Math.random() * 55) * 1000;

  return diffMinutes * 60 * 1000 + randomOffsetMs;
}

function randomSleep(minMs, maxMs) {
  const delay = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise(resolve => setTimeout(resolve, delay));
}

function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Генератор рваных пауз (минуты + случайные секунды)
function generateChaoticDelays(count) {
  const baseMinutes = [2, 3, 4, 7, 11, 3];
  const shuffledMinutes = shuffleArray(baseMinutes);

  const delays = [];
  for (let i = 0; i < count; i++) {
    const mins = shuffledMinutes[i % shuffledMinutes.length];
    const secs = Math.floor(Math.random() * 54) + 4; // +4..57 секунд
    delays.push((mins * 60 + secs) * 1000);
  }
  return delays;
}

// Легкая уникализация текста, чтобы посты не повторялись байт-в-байт
function addMicroVariation(text) {
  const endings = [
    '',
    '\nАктуально, пока объявление висит.',
    '\nПо всем вопросам лучше писать сразу на Куфар.',
    '\nЕсли нужно больше фото — пишите в лс.',
    '\nВозможна отправка почтой по РБ.',
  ];
  const randomEnding = endings[Math.floor(Math.random() * endings.length)];
  return text.trim() + randomEnding;
}

// Обработка ошибок API и мгновенный стоп-кран при проблемах с токеном
function handleApiError(error, context) {
  const errData = error.response?.data?.error || error.response?.data || error.message;
  log(`ОШИБКА (${context}) | Детали: ${JSON.stringify(errData)}`);

  if (errData?.code === 190 || JSON.stringify(errData).includes('OAuthException')) {
    isTokenValid = false;
    log('КРИТИЧНО: Токен недействителен (code 190). Скрипт остановлен во избежание бана!');
  }
}

// Публикация одного поста (поддерживает и объекты {text, image_url}, и обычные строки)
async function publishPost(postItem) {
  if (!isTokenValid) return null;

  const rawText = typeof postItem === 'string' ? postItem : postItem.text;
  const imageUrl = typeof postItem === 'object' && postItem.image_url ? postItem.image_url.trim() : null;

  const finalText = addMicroVariation(rawText);
  const hasImage = Boolean(imageUrl);

  const params = {
    media_type: hasImage ? 'IMAGE' : 'TEXT',
    text: finalText,
    access_token: ACCESS_TOKEN,
  };

  if (hasImage) {
    params.image_url = imageUrl;
  }

  try {
    const createRes = await axios.post(
      `https://graph.threads.net/v1.0/${USER_ID}/threads`,
      null,
      { params }
    );

    const creationId = createRes.data.id;
    // Для картинок даем 20–30 сек на скачивание серверами Meta, для текста 12–21 сек
    const waitTime = hasImage
      ? Math.floor(Math.random() * 10000) + 20000
      : Math.floor(Math.random() * 9000) + 12000;

    log(`Контейнер ${creationId} (${params.media_type}) создан. Ждем ${Math.round(waitTime / 1000)} сек...`);
    await new Promise(r => setTimeout(r, waitTime));

    const publishRes = await axios.post(
      `https://graph.threads.net/v1.0/${USER_ID}/threads_publish`,
      null,
      {
        params: {
          creation_id: creationId,
          access_token: ACCESS_TOKEN,
        },
      }
    );

    const postId = publishRes.data.id;
    log(`УСПЕХ: Опубликован пост ID ${postId} (${params.media_type})`);
    return postId;
  } catch (error) {
    handleApiError(error, 'ПУБЛИКАЦИЯ');
    return null;
  }
}

// Удаление поста по ID
async function deletePost(postId) {
  if (!isTokenValid) return false;

  try {
    await axios.delete(`https://graph.threads.net/v1.0/${postId}`, {
      params: { access_token: ACCESS_TOKEN },
    });
    log(`УДАЛЕНО: Пост ID ${postId} успешно удален.`);
    return true;
  } catch (error) {
    const msg = JSON.stringify(error.response?.data || '');
    if (msg.includes('does not exist') || error.response?.status === 404) {
      log(`ИНФО: Пост ID ${postId} уже не существует, убираем из очереди.`);
      return true;
    }
    handleApiError(error, `УДАЛЕНИЕ поста ${postId}`);
    return false;
  }
}

// Обработка очереди на удаление
async function processDeletionQueue() {
  if (!isTokenValid || !fs.existsSync(QUEUE_FILE)) return;

  let queue = [];
  try {
    queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
  } catch (e) {
    log(`ОШИБКА чтения ${QUEUE_FILE}: ${e.message}`);
    return;
  }

  const now = Date.now();
  const remainingQueue = [];

  for (const item of queue) {
    if (!isTokenValid) {
      remainingQueue.push(item);
      continue;
    }

    if (now >= item.deleteAt) {
      const deleted = await deletePost(item.id);
      if (!deleted) {
        remainingQueue.push(item);
      }
      // Пауза 15–35 секунд между удалениями
      await randomSleep(15000, 35000);
    } else {
      remainingQueue.push(item);
    }
  }

  fs.writeFileSync(QUEUE_FILE, JSON.stringify(remainingQueue, null, 2));
}

// Главный процесс
async function runBot() {
  log(`Скрипт запущен. Окно публикаций: 07:00 — 00:00 (${TIMEZONE}).`);

  // Фоновый цикл удаления старых постов
  const deletionLoop = async () => {
    while (isTokenValid) {
      await processDeletionQueue();
      await randomSleep(3 * 60 * 1000, 5 * 60 * 1000);
    }
  };
  deletionLoop();

  // Основной цикл публикаций
  while (isTokenValid) {
    // 1. Проверка ночного времени (00:01 – 06:59)
    if (!isAllowedTime()) {
      const sleepMs = getMsUntilMorning();
      const wakeUpTime = new Date(Date.now() + sleepMs).toLocaleTimeString('ru-RU', {
        timeZone: TIMEZONE,
      });
      log(`Ночной режим (00:01 - 06:59). Публикации запрещены. Спим до ~${wakeUpTime}...`);
      await new Promise(r => setTimeout(r, sleepMs));
      continue;
    }

    let allPosts = [];
    try {
      allPosts = JSON.parse(fs.readFileSync(POSTS_FILE, 'utf8'));
    } catch (e) {
      log(`ОШИБКА чтения ${POSTS_FILE}: ${e.message}. Повтор через 5 минут.`);
      await randomSleep(5 * 60 * 1000, 6 * 60 * 1000);
      continue;
    }

    if (!allPosts.length) {
      log('Файл posts.json пуст. Ожидание 10 минут...');
      await randomSleep(10 * 60 * 1000, 11 * 60 * 1000);
      continue;
    }

    // Выбираем случайное количество постов за заход (от 4 до 6, если в файле >= 6)
    const minBatch = Math.min(4, allPosts.length);
    const maxBatch = Math.min(6, allPosts.length);
    const batchSize = Math.floor(Math.random() * (maxBatch - minBatch + 1)) + minBatch;

    const shuffledPosts = shuffleArray(allPosts).slice(0, batchSize);
    const delays = generateChaoticDelays(shuffledPosts.length - 1);

    log(`Начинаем серию из ${shuffledPosts.length} постов.`);

    for (let i = 0; i < shuffledPosts.length; i++) {
      if (!isTokenValid) break;

      // Повторная проверка времени перед каждым постом
      if (!isAllowedTime()) {
        log('Наступило 00:01. Прерываем текущую серию до 07:00 утра.');
        break;
      }

      const postId = await publishPost(shuffledPosts[i]);

      if (postId) {
        const queue = fs.existsSync(QUEUE_FILE)
          ? JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'))
          : [];

        // Случайный разброс времени удаления (+- 15 минут)
        const jitterMs = (Math.floor(Math.random() * 30) - 15) * 60 * 1000;
        queue.push({
          id: postId,
          deleteAt: Date.now() + POST_LIFETIME_HOURS * 60 * 60 * 1000 + jitterMs,
        });
        fs.writeFileSync(QUEUE_FILE, JSON.stringify(queue, null, 2));
      }

      // Ждем рваный интервал перед следующим постом
      if (i < shuffledPosts.length - 1 && isTokenValid) {
        const waitMs = delays[i];
        const m = Math.floor(waitMs / 60000);
        const s = Math.floor((waitMs % 60000) / 1000);
        log(`Пауза перед следующим постом: ${m} мин. ${s} сек.`);
        await new Promise(r => setTimeout(r, waitMs));
      }
    }

    if (!isTokenValid) break;
    if (!isAllowedTime()) continue;

    // Пауза после завершения всей серии (от 4.5 до 5.5 часов)
    const cyclePauseMs =
      (PAUSE_BETWEEN_CYCLES_HOURS * 60 + (Math.floor(Math.random() * 60) - 30)) * 60 * 1000;
    const nextRunTime = new Date(Date.now() + cyclePauseMs).toLocaleTimeString('ru-RU', {
      timeZone: TIMEZONE,
    });
    log(`Серия завершена. Следующая серия ориентировочно в ${nextRunTime}.`);
    await new Promise(r => setTimeout(r, cyclePauseMs));
  }
}

runBot();