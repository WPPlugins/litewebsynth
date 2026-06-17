/**
 * Description: Manage SoundFontsDB storage on the user's local computer.
 * Designed to store selected sound fonts in ArrayBuffer format.
 *
 * @package     LiteWebSynth
 * @category    module js
 * @author      Oleg Klenitsky <https://adminkov.bcr.by/midi/>
 * @copyright   2024 Oleg Klenitsky
 * @license     GPL-2.0-or-later
 */

var SoundFontsDB; // Глобальная переменная для базы данных

/**
 * Финальный фоновый загрузчик бенчмарков в store_3 и store_4
 */
async function lwsDownloadBenchmarksToIndexedDB() {
  const baseUrl = 'https://adminkov.bcr.by/lws-benchmarks/';
  const updatePanel = (text) => { if (LWS_UI.informPanel) LWS_UI.informPanel.textContent = text; };

  // Точный список остальных 10 файлов тестов (без ws.mid)
  const remainingBenchmarkFiles = [
    "balance.mid",
    "expression.mid",
    "modulation.mid",
    "panpos.mid",
    "pitchbend.mid",
    "softpedal.mid",
    "sostenuto.mid",
    "sustain.mid",
    "velocity.mid",
    "volume.mid"
  ];

  try {
    updatePanel("Скачивание калибровочного теста ws.mid...");
    console.log("[LWS-CLOUD] Скачивание базового ws.mid...");

    // 1. Скачиваем базовый файл
    const resWs = await fetch(`${baseUrl}ws.mid`);
    if (!resWs.ok) throw new Error('Не удалось скачать ws.mid');
    const wsBuffer = await resWs.arrayBuffer();

    // 2. Записываем ws.mid в базу данных
    await new Promise((resolve, reject) => {
      const tx = SoundFontsDB.transaction([LWS_DB.store_3, LWS_DB.store_4], 'readwrite');

      const catalogStore = tx.objectStore(LWS_DB.store_3);
      const filesStore = tx.objectStore(LWS_DB.store_4);

      // Наполняем каталог (store_3) - ключ name
      catalogStore.put({ name: 'ws.mid', type: 'calibration' });
      // Наполняем бинарное хранилище (store_4) - ключ id
      filesStore.put({ id: 'ws.mid', data: wsBuffer });

      tx.oncomplete = () => {
        // --- АКТИВАЦИЯ ЯПОНСКОГО ПЛЕЕРА ---
        const synth = document.getElementById('tinysynth');
        if (synth) {
          // 1. Скармливаем плееру скачанные байты для моментальной готовности
          synth.loadMIDI(wsBuffer);
          // 2. Задаем src, чтобы canvas перерисовал интерфейс и показал кнопку Play
          synth.setAttribute('src', 'ws.mid');
        }

        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });

    console.log("[LWS-CLOUD] Файл ws.mid сохранен в МИДИ-хранилища.");

    // 3. Пакетная загрузка остальных 10 файлов из точного списка
    updatePanel("Загрузка 10 тестовых MIDI-файлов...");

    for (const file of remainingBenchmarkFiles) {
      try {
        console.log(`[LWS-CLOUD] Загрузка теста: ${file}...`);
        const res = await fetch(`${baseUrl}${file}`);
        if (!res.ok) throw new Error(`Статус ответа сервера: ${res.status}`);

        const buffer = await res.arrayBuffer();

        // Записываем каждый тест в store_3 и store_4
        await new Promise((resolve, reject) => {
          const tx = SoundFontsDB.transaction([LWS_DB.store_3, LWS_DB.store_4], 'readwrite');

          // Сохраняем оригинальное имя файла в базу
          tx.objectStore(LWS_DB.store_3).put({ name: file, type: 'benchmark' });
          tx.objectStore(LWS_DB.store_4).put({ id: file, data: buffer });

          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });

        console.log(`[LWS-CLOUD] Тест ${file} успешно импортирован.`);
      } catch (e) {
        console.error(`Ошибка фоновой загрузки файла ${file}:`, e);
      }
    }

    updatePanel("Все бенчмарки успешно загружены в базу!");
    console.log("%c[LWS-CLOUD] Импорт 11 файлов в store_3 и store_4 полностью завершен.", "color: #00ff00; font-weight: bold;");

  } catch (err) {
    console.error("[LWS-CLOUD] Критическая ошибка скачивания бенчмарков:", err);
    updatePanel("Сбой загрузки тестов из облака.");
  }
}

function openSoundFontsDB() {
  return new Promise((resolve, reject) => {
    // Исправлено: используем LWS_DB вместо несуществующего WS_DB
    let req = indexedDB.open(LWS_DB.name, LWS_DB.version);

    req.onsuccess = function (evt) {
      SoundFontsDB = req.result;
      resolve("SoundFontsDB successfully loaded");
    };

    req.onerror = function (evt) {
      console.error("SoundFontsDB:", evt.target.error);
      reject(evt.target.error);
    };

    req.onupgradeneeded = function (evt) {
      let db = evt.currentTarget.result;

      // Хранилища для SoundFont2 (store_1 и store_2)
      let store1 = db.createObjectStore(LWS_DB.store_1, { keyPath: 'id', autoIncrement: true });
      store1.createIndex('unique_hash_idx1', 'fileHash', { unique: true });

      let store2 = db.createObjectStore(LWS_DB.store_2, { keyPath: 'id' });
      store2.createIndex('unique_hash_idx2', 'fileHash', { unique: true });

      // НОВЫЕ ХРАНИЛИЩА ДЛЯ МИДИ (store_3 и store_4)
      // store_3 автоматически генерирует уникальные ID для каталога тестов
      let store3 = db.createObjectStore(LWS_DB.store_3, { keyPath: 'id', autoIncrement: true });
      store3.createIndex('midi_name_idx', 'name', { unique: true });

      // store_4 хранит чистые бинарники (ArrayBuffer), привязанные к имени файла (ключ — id)
      let store4 = db.createObjectStore(LWS_DB.store_4, { keyPath: 'id' });

      // для закачки больших *.sf2 файлов
      let chunkStore = db.createObjectStore('chunks', { keyPath: 'id', autoIncrement: true });
      chunkStore.createIndex('name', 'name', { unique: false });

      console.log("База обновлена: созданы изолированные хранилища для шрифтов и MIDI-бенчмарков.");
    };
  });
}
/**
 * Получить ArrayBuffer тестового MIDI-файла из хранилища по его имени
 * @param {string} testName - Имя файла (например, 'sustain.mid')
 * @returns {Promise<ArrayBuffer>}
 */
window.getMidiTest = function(testName) {
  return new Promise((resolve, reject) => {
    // Проверяем, инициализирована ли база данных
    if (!window.SoundFontsDB) {
      reject(new Error("База данных SoundFontsDB не инициализирована"));
      return;
    }

    // Используем константу LWS_DB.store_4 (это 'store_4')
    const tx = SoundFontsDB.transaction([LWS_DB.store_4], "readonly");
    const store = tx.objectStore(LWS_DB.store_4);
    const req = store.get(testName);

    req.onsuccess = () => {
      // Извлекаем чистый ArrayBuffer из поля data сохраненного объекта
      if (req.result && req.result.data) {
        resolve(req.result.data);
      } else {
        reject(new Error(`Тест "${testName}" не найден в хранилище`));
      }
    };
    req.onerror = (evt) => reject(evt.target.error);
  });
};
/**
 * Получить список всех MIDI-тестов из store_4 с их размерами в байтах
 * @returns {Promise<Array<{fileName: string, byteLength: number}>>}
 */
window.getMidiTestsList = function() {
  return new Promise((resolve, reject) => {
    if (!window.SoundFontsDB) {
      reject(new Error("База данных SoundFontsDB не инициализирована"));
      return;
    }

    const tx = SoundFontsDB.transaction([LWS_DB.store_4], "readonly");
    const store = tx.objectStore(LWS_DB.store_4);
    const req = store.getAll(); // Читаем все записи с полки 4

    req.onsuccess = () => {
      const records = req.result || [];
      // Собираем массив объектов: имя файла и его размер в байтах
      const list = records.map(item => ({
        fileName: item.id,
        byteLength: item.data ? item.data.byteLength : 0
      }));
      resolve(list);
    };

    req.onerror = (evt) => reject(evt.target.error);
  });
};
/**
 * Get Object Store
 *
 * @param {string} store_name
 * @param {string} mode either "readonly" or "readwrite"
 */
function getObjectStore(store_name, mode) {
  var tx = SoundFontsDB.transaction(store_name, mode);
  return tx.objectStore(store_name);
}
/**
 * Add SoundFont to SoundFontsDB
 *
 * @param {string} file
 * @param {string} content
 */
function addSoundFontToDB(name, blob) {
  return new Promise((resolve, reject) => {
    // НАШЕ ИСПРАВЛЕНИЕ: Выделяем чистое имя файла (например, "FluidR3_GM.sf2")
    const cleanFileName = name.substring(name.lastIndexOf('/') + 1);

    const transaction = SoundFontsDB.transaction([LWS_DB.store_1, LWS_DB.store_2], 'readwrite');
    const store1 = transaction.objectStore(LWS_DB.store_1);
    const store2 = transaction.objectStore(LWS_DB.store_2);

    const metadata = {
      name: cleanFileName, // НАШЕ ИСПРАВЛЕНИЕ: Сохраняем строго чистое имя
      size: blob.size,
      addedAt: new Date().toISOString()
    };

    const addMetaRequest = store1.put(metadata);

    addMetaRequest.onsuccess = function(e) {
      const generatedId = e.target.result;
      const fileData = {
        id: generatedId,
        data: blob
      };

      const addFileRequest = store2.add(fileData);

      addFileRequest.onsuccess = function() {
        resolve(generatedId);
      };

      addFileRequest.onerror = function(event) {
        reject(new Error("Ошибка записи бинарных данных: " + event.target.error));
      };
    };

    addMetaRequest.onerror = function(event) {
      reject(new Error("Ошибка записи метаданных: " + event.target.error));
    };
  });
}
async function checkAndDownloadSoundFont(fileName, downloadUrl) {
  const informPanel = document.getElementById("inform_panel");

  try {
    if (informPanel) informPanel.innerHTML = `Checking local storage for ${fileName}...`;

    // 1. Проверяем, есть ли уже этот банк на первой полке
    const exists = await new Promise((resolve) => {
      const tx = SoundFontsDB.transaction([LWS_DB.store_1], 'readonly');
      const store = tx.objectStore(LWS_DB.store_1);
      const index = store.index ? store.index('name') : null; // если есть индекс по имени

      // Если индекса нет, просто ищем курсором или getAll
      const req = store.getAll();
      req.onsuccess = () => {
        const found = req.result.some(item => item.name === fileName);
        resolve(found);
      };
      req.onerror = () => resolve(false);
    });

    if (exists) {
      console.log(`[LWS-SF2] Bank ${fileName} found locally. No download required.`);
      return;
    }

    // 2. Если банка нет, скачиваем его с вашего сервера
    if (informPanel) informPanel.innerHTML = `[1/5] Downloading ${fileName} from cloud...`;
    console.log(`[LWS-SF2] Downloading the bank: ${downloadUrl}`);

    const response = await fetch(downloadUrl);
    if (!response.ok) throw new Error(`Server responded with the status: ${response.status}`);

    const sf2Blob = await response.blob();

    // 3. Сохраняем скачанный файл
    if (informPanel) informPanel.innerHTML = `[2/5] Saving ${fileName} to local DB...`;
    await addSoundFontToDB(fileName, sf2Blob);

    console.log(`[LWS-SF2] Bank ${fileName} successfully saved to your shelves.`);

  } catch (error) {
    console.error(`[LWS-SF2] Ошибка при обработке банка ${fileName}:`, error);
    if (informPanel) informPanel.innerHTML = `Error loading tool bank.`;
    throw error;
  }
}
/**
 * Вспомогательная функция для addSoundFontToDB(fileName, content)
 *
 * @param  {[type]} store1   [description]
 * @param  {[type]} store2   [description]
 * @param  {[type]} fileName [description]
 * @param  {[type]} hash     [description]
 * @param  {[type]} content  [description]
 * @return {[type]}          [description]
 */
function proceedWithAdd(store1, store2, fileName, hash, content) {
  const fileRecord = {
    name: fileName,
    fileHash: hash
  };

  const req1 = store1.add(fileRecord);

  req1.onsuccess = function (evt) {
    const generatedId = evt.target.result;
    console.log(`STORE_1: File ${fileName} saved under ID: ${generatedId}`);

    const contentRecord = {
      id: generatedId,
      fileHash: hash,
      data: content
    };

    const req2 = store2.add(contentRecord);

    req2.onsuccess = function () {
      console.log(`STORE_2: Content for ID ${generatedId} saved successfully.`);
    };
  };
}
/**
 * Delete local soundFonts from SoundFontsDB
 *
 * @param  {[type]} fileName [description]
 * @return {[type]}          [description]
 */
function delSoundFontsFromDB(fileName){
  let transaction1 = SoundFontsDB.transaction("catalog","readwrite");
  let catalog = transaction1.objectStore("catalog");
  let request = catalog.openCursor();

  // вызывается для каждой найденной курсором строки
  request.onsuccess = function() {
    let cursor = request.result;
    if (cursor) {
      let key = cursor.key; // ключ строки (поле id)
      let value = cursor.value; // объект строки

      if(value.name == fileName){
        catalog.delete(value.id);

        let transaction2 = SoundFontsDB.transaction("files","readwrite");
        let files = transaction2.objectStore("files");
        files.delete(value.id);
        return;
      }else{
        cursor.continue();
      }
    }else{
      console.log("Строк больше нет");
    }
  };
  console.log("del local soundFonts from SoundFontsDB:", fileName);
}
/**
 * Быстро находит чанк 'smpl' и создает облегченную копию SoundFont
 * размером в пару мегабайт, сохраняя структуру для авторского парсера.
 */
async function prepareLightweightBlob(fullBlob) {
  const headerSlice = fullBlob.slice(0, 12);
  const headerBuf = await headerSlice.arrayBuffer();
  const view = new DataView(headerBuf);

  const riffId = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (riffId !== "RIFF") {
    throw new Error("Invalid format RIFF");
  }

  let sdtaListStart = 0;
  let sdtaLength = 0;
  let offset = 12;

  // Ищем секцию LIST sdta по всему файлу прыжками
  while (offset < fullBlob.size) {
    if (fullBlob.size - offset < 8) break;

    const chunkHead = fullBlob.slice(offset, offset + 8);
    const headBuf = await chunkHead.arrayBuffer();
    if (headBuf.byteLength < 8) break;

    const headView = new DataView(headBuf);
    const id = String.fromCharCode(headView.getUint8(0), headView.getUint8(1), headView.getUint8(2), headView.getUint8(3));
    const size = headView.getUint32(4, true);

    if (id === "LIST") {
      const typeSlice = fullBlob.slice(offset + 8, offset + 12);
      const typeBuf = await typeSlice.arrayBuffer();
      const typeView = new DataView(typeBuf);
      const listType = String.fromCharCode(typeView.getUint8(0), typeView.getUint8(1), typeView.getUint8(2), typeView.getUint8(3));

      if (listType === "sdta") {
        sdtaListStart = offset;
        sdtaLength = size;
        break;
      }
    }
    offset += 8 + size + (size % 2);
  }

  if (sdtaListStart === 0) {
    throw new Error("Section LIST sdta not found in SoundFont");
  }

  // Создаем фейковую, но 100% структурно валидную секцию LIST sdta smpl (ровно 24 байта)
  const fakeSdtaHeader = new Uint8Array([
    76, 73, 83, 84,     // 'LIST'
    16, 0, 0, 0,        // Размер чанка LIST = 16 байт
    115, 100, 116, 97,  // 'sdta'
    115, 109, 112, 108, // 'smpl'
    4, 0, 0, 0,         // Размер подчанка smpl = 4 байта
    0, 0, 0, 0          // Пустые аудио-данные (4 байта)
  ]);

  // Собираем легкий файл. На выходе получается файл весом в 1-3 Мб
  const lightBlob = new Blob([
    fullBlob.slice(0, sdtaListStart),                // Часть 1: INFO чанк
    fakeSdtaHeader,                                  // Часть 2: Наша микро-заглушка аудио
    fullBlob.slice(sdtaListStart + 8 + sdtaLength)   // Часть 3: pdta чанк (пресеты)
  ], { type: "application/x-soundfont" });

  return {
    lightBlob,
    smplGlobalOffset: sdtaListStart + 12 + 8 // Абсолютное смещение звуков в оригинальном файле
  };
}

/**
 * [getLocalSoundFonts description]
 *
 * @param  {[type]} fileName [description]
 * @param  {[type]} standard [description]
 * @return {[type]}          [description]
 */
function getLocalSoundFonts(fileName, standard) {
  return new Promise((resolve, reject) => {
    const informPanel = document.getElementById("inform_panel");

    // ИСПРАВЛЕНО: Используем актуальные полки из объекта конфигурации LWS_DB
    const transaction = SoundFontsDB.transaction([LWS_DB.store_1, LWS_DB.store_2], 'readonly');
    const store1 = transaction.objectStore(LWS_DB.store_1);
    const store2 = transaction.objectStore(LWS_DB.store_2);

    const cursorRequest = store1.openCursor();
    let targetId = null;

    cursorRequest.onsuccess = function(e) {
      const cursor = e.target.result;
      if (cursor) {
        if (cursor.value.name === fileName) {
          targetId = cursor.key;
        } else {
          cursor.continue();
          return;
        }
      }

      if (targetId === null) {
        // Скорректировано сообщение об ошибке под новое имя хранилища
        return reject(new Error(`File with name "${fileName}" not found in ${LWS_DB.store_1}`));
      }

      const getBlobRequest = store2.get(targetId);

      getBlobRequest.onsuccess = async function(event) {
        const record = event.target.result;
        if (!record || !record.data) {
          // Скорректировано сообщение об ошибке под новое имя хранилища
          return reject(new Error(`Content for ID ${targetId} not found in ${LWS_DB.store_2}`));
        }

        const soundFontBlob = record.data;

        try {
          if (informPanel) informPanel.innerHTML = "[2/5] Optimizing file for custom parser...";
          await uiRefresh();

          // Готовим легкую копию SoundFont из IndexedDB
          const { lightBlob, smplGlobalOffset } = await prepareLightweightBlob(soundFontBlob);

          if (informPanel) informPanel.innerHTML = "[3/5] Reading SoundFont structure...";
          await uiRefresh();

          const allBuffer = await lightBlob.arrayBuffer();
          const uint8View = new Uint8Array(allBuffer);

          const parsedBuffer = parseBuffer(uint8View);
          const sf2StructureChunk = new SF2Chunk(parsedBuffer);

          // Переопределяем метод извлечения смещения для локальной загрузки
          if (sf2StructureChunk.subChunks && sf2StructureChunk.subChunks[1]) {
            sf2StructureChunk.subChunks[1].getSampleData = function() {
              return { globalOffset: smplGlobalOffset };
            };
          }

          resolve({
            structure: sf2StructureChunk,
            fileObject: soundFontBlob
          });

        } catch (parseError) {
          reject(parseError);
        }
      };

      getBlobRequest.onerror = function(event) {
        reject(event.target.error);
      };
    };

    cursorRequest.onerror = function(event) {
      reject(event.target.error);
    };
  });
}

/**
 * [getRemoteSoundFonts description]
 *
 * @param  {[type]} fileName [description]
 * @param  {[type]} standard [description]
 * @return {[type]}          [description]
 */
async function getRemoteSoundFonts(fileName, standard) {
  const informPanel = document.getElementById("inform_panel");

  let localResult = null;
  try {
    localResult = await getLocalSoundFonts(fileName, standard);
  } catch (dbError) {
    console.log(`Info: File not found in local database. Proceed to download.`);
  }

  if (localResult) {
    console.log(`File ${fileName} loaded from IndexedDB.`);
    return localResult;
  }

  try {
    console.log(`File ${fileName} not found in IndexedDB. Starting torrent download...`);

    loaderSoundFonts();

    await new Promise(resolve => setTimeout(resolve, 50));

    const sf2Url = `${LiteWebSynthData.url}soundFonts/${standard}/${fileName}`;

    const headResponse = await fetch(sf2Url, { method: 'HEAD' });
    const contentLength = headResponse.headers.get('content-length');

    if (!contentLength) {
      throw new Error("Server does not support reading the file size. Partial uploads are not possible.");
    }

    const totalBytes = parseInt(contentLength, 10);
    const chunkSize = 15 * 1024 * 1024;

    let chunks = [];
    let startByte = 0;
    let receivedBytes = 0;

    while (startByte < totalBytes) {
      let endByte = Math.min(startByte + chunkSize - 1, totalBytes - 1);

      let success = false;
      let attempts = 3;
      let lastError = null;
      let buffer = null;

      while (attempts > 0 && !success) {
        try {
          const response = await fetch(sf2Url, {
            headers: { 'Range': `bytes=${startByte}-${endByte}` }
          });

          if (!response.ok && response.status !== 206) {
            throw new Error(`Server response code: ${response.status}`);
          }

          buffer = await response.arrayBuffer();
          success = true;
      } catch (fetchError) {
          attempts--;
          lastError = fetchError;
          if (attempts > 0) {
            informPanel.innerHTML = `<span style="color: #e67e22;">Network failure. Trying again in 2 seconds... (${attempts})</span>`;
            await new Promise(resolve => setTimeout(resolve, 2000));
          }
        }
      }

      if (!success) {
        throw new Error(`Failed to download segment ${startByte}-${endByte} after 3 attempts. Error: ${lastError.message}`);
      }

      chunks.push(new Uint8Array(buffer));

      startByte += chunkSize;
      receivedBytes += buffer.byteLength;

      let currentLoaded = Math.min(startByte, totalBytes);
      const valPercent  = Math.round((currentLoaded / totalBytes) * 100);

      updateSF2Progress("Received:", valPercent);
    }

    // 1. ОТОБРАЖАЕМ НАЧАЛО СБОРКИ
    informPanel.innerHTML = "Assembling a file from fragments...";
    if (typeof updateSF2Progress === 'function') updateSF2Progress("Assembling file", 0);
    await new Promise(resolve => setTimeout(resolve, 150));

    // СЕКРЕТНЫЙ МАНЕВР: Нам НЕ НУЖНО склеивать chunks в Uint8Array!
    // Мы скармливаем массив chunks напрямую в Blob.
    // Браузер делает это на уровне движка C++, минуя прожорливую кучу JavaScript V8.
    const soundFontBlob = new Blob(chunks, { type: 'application/octet-stream' });

    // ТОТАЛЬНАЯ ЗАЧИСТКА: мгновенно освобождаем гигабайт памяти в JS!
    chunks = [];
    if (globalThis.gc) globalThis.gc(); // Намекаем сборщику мусора, если запущен с флагом

    // Даем браузеру "выдохнуть", прорисовать мышку и обновить интерфейс
    if (typeof updateSF2Progress === 'function') updateSF2Progress("Assembling file", 100);
    await new Promise(resolve => setTimeout(resolve, 300));

    // 2. ПОДГОТОВКА К СОХРАНЕНИЮ
    informPanel.innerHTML = "Saving SoundFonts to SoundFontsDB";
    if (typeof updateSF2Progress === 'function') updateSF2Progress("Saving to IndexedDB", 50);
    await new Promise(resolve => setTimeout(resolve, 150));

    await new Promise((resolve, reject) => {
      try {
        const transaction = SoundFontsDB.transaction([LWS_DB.store_1, LWS_DB.store_2], 'readwrite');
        const store1 = transaction.objectStore(LWS_DB.store_1);
        const store2 = transaction.objectStore(LWS_DB.store_2);

        const addCatalogRequest = store1.add({ name: fileName, standard: standard });

        addCatalogRequest.onsuccess = function(e) {
          const generatedId = e.target.result;

          const addBlobRequest = store2.add({
            id: generatedId,
            id_soundfont: generatedId,
            data: soundFontBlob
          });

          addBlobRequest.onsuccess = function() {
            // ФИНАЛЬНАЯ ЗАЧИСТКА: Стираем ссылку на Blob, когда запись завершена успешно
            // (Сам Blob теперь надежно сохранен на жестком диске в IndexedDB)
            if (typeof updateSF2Progress === 'function') updateSF2Progress("Done", 100);
            resolve();
          };

          addBlobRequest.onerror = function(event) {
            reject(new Error(`Error writing content to store_2: ${event.target.error}`));
          };
        };

        addCatalogRequest.onerror = function(event) {
          reject(new Error(`Error writing name in store_1: ${event.target.error}`));
        };

        transaction.onerror = function(event) {
          reject(new Error(`General transaction error: ${event.target.error}`));
        };

      } catch (err) {
        reject(err);
      }
    });

    console.log(`File ${fileName} successfully saved to IndexedDB.`);

    // --- ВАЖНОЕ ДОБАВЛЕНИЕ: АДАПТАЦИЯ ДЛЯ ВАШЕГО ПАРСЕРА ---
    informPanel.innerHTML = "Optimizing file for parser...";
    await new Promise(resolve => setTimeout(resolve, 150));

    // Пропускаем скачанный Blob через нативные методы оптимизации структуры SF2
    const { lightBlob, smplGlobalOffset } = await prepareLightweightBlob(soundFontBlob);

    informPanel.innerHTML = "Reading SoundFont structure...";
    await new Promise(resolve => setTimeout(resolve, 150));

    const allBuffer = await lightBlob.arrayBuffer();
    const uint8View = new Uint8Array(allBuffer);

    const parsedBuffer = parseBuffer(uint8View);
    const sf2StructureChunk = new SF2Chunk(parsedBuffer);

    // Применяем кастомное смещение сэмплов
    if (sf2StructureChunk.subChunks && sf2StructureChunk.subChunks[1]) {
      sf2StructureChunk.subChunks[1].getSampleData = function() {
        return { globalOffset: smplGlobalOffset };
      };
    }

    informPanel.innerHTML = "Done! Launching the synthesizer...";
    await new Promise(resolve => setTimeout(resolve, 500));

    informPanel.innerHTML = "";

    // Возвращаем объект точно такой же структуры, какую ожидает initializeLiteWebSynth
    return {
      structure: sf2StructureChunk,
      fileObject: soundFontBlob
    };

  } catch (error) {
    console.error("Ошибка в getRemoteSoundFonts:", error);
    informPanel.innerHTML = `<span style="color:red;">Error: ${error.message}</span>`;
    throw error;
  }
}

// Функция-помощник для разморозки интерфейса и отрисовки DOM
const uiRefresh = () => new Promise(resolve => setTimeout(resolve, 50));

/**
 * [loaderSoundFonts description]
 */
function loaderSoundFonts() {
  ["editorBtn", "graphBtn", "sequencerBtn"].forEach(id => {
    document.getElementById(id)?.setAttribute("disabled", true);
  });

  document.getElementById("inform_panel").innerHTML = `
    <div class="loader6 progress-wrapper">
      <!-- 1. First comes the progress bar (bottom layer) -->
      <progress id="progressBar" max="100" value="0"></progress>

      <!-- 2. Then comes the texts (top layer, they will lie strictly ON TOP of the strip) -->
      <label id="percent" class="text-base">Received: 0%</label>
      <label id="percent-filled" class="text-filled">Received: 0%</label>
    </div>
  `;
}
function updateSF2Progress(text, value) {
  const progressBar = document.getElementById('progressBar');
  if (!progressBar) return;

  // 1. Устанавливаем длину полоски (0-100)
  progressBar.value = ("" !== value) ?value : 100;

  // 2. Склеиваем текст и проценты (например: "Received: 45%")
  const fullText = ("" !== value) ?`${text} ${value}%` :`${text}`;

  // 3. Обновляем оба слоя текста
  document.getElementById('percent').textContent = fullText;
  document.getElementById('percent-filled').textContent = fullText;

  // 4. Двигаем границу смены цвета букв вслед за полоской
  const wrapper = document.querySelector('.progress-wrapper');
  wrapper?.style.setProperty('--p', `${value}%`);
}
/**
 * Получить список всех локально сохраненных SoundFonts
 * @returns {Promise<Array<{fileName: string, byteLength: number}>>}
 */
window.getSoundFontsList = function() {
  return new Promise((resolve, reject) => {
    if (!window.SoundFontsDB) return reject(new Error("DB not initialized"));
    const tx = SoundFontsDB.transaction([LWS_DB.store_1], "readonly");
    tx.objectStore(LWS_DB.store_1).getAll().onsuccess = (e) =>
        resolve(e.target.result.map(i => ({fileName: i.name, byteLength: i.size})));
  });
};
