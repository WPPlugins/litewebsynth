/**
 * Description: WebAudio oscillograph.
 *
 * @package     LiteWebSynth
 * @category    module js
 * @author      Oleg Klenitsky <https://adminkov.bcr.by/midi/>
 * @copyright   2024 Oleg Klenitsky
 * @license     GPL-2.0-or-later
 */

"use strict";

// Единый объект состояния модуля для защиты от глобальных конфликтов
const OscConfig = {
  canvas: null,
  ctx: null,
  synth: null,
  timbreEditor: null,

  isPowerOn: false,
  currentMode: 'sw0',
  animationFrameId: null,

  // Новые параметры чувствительности ползунков
  scaleX: 3,  // По умолчанию средний масштаб (fftSize = 1024)
  scaleY: 0,  // По умолчанию исходная вертикальная чувствительность (1:1)

  ram: {
    history: [], maxLength: 180, maxPeak: 0, lastUsed: 0, delta: 0,
    updateTimer: 0, lastDisplayed: 0, freezeUntil: 0, lastText: " 0.0Mb", lastColor: "#CACACA"
  }
};

/**
 * СБРОС СОСТОЯНИЯ ОСЦИЛЛОГРАФА (Вызывается при загрузке нового MIDI или смене стандартов GM/GS/XG)
 */
function resetOscillographState() {
  // 1. Возвращаем ползунки в дефолтное состояние, как при первой загрузке
  OscConfig.scaleX = 3; // Сброс на fftSize = 1024
  OscConfig.scaleY = 0; // Сброс амплитуды на 1:1

  // Синхронизируем физическое положение ползунков в HTML, если они есть на экране
  const sliderX = document.getElementById('scaleX');
  const sliderY = document.getElementById('scaleY');
  if (sliderX) sliderX.value = 3;
  if (sliderY) sliderY.value = 0;

  // 2. Полностью вычищаем историю и пики RAM-монитора (sw5)
  OscConfig.ram.history = [];
  OscConfig.ram.maxPeak = 0;
  OscConfig.ram.lastUsed = 0;
  OscConfig.ram.delta = 0;
  OscConfig.ram.updateTimer = 0;
  OscConfig.ram.lastDisplayed = 0;
  OscConfig.ram.freezeUntil = 0;
  OscConfig.ram.lastText = " 0.0Mb";
  OscConfig.ram.lastColor = "#CACACA";

  // 3. Если прибор включен и работает в режиме живого звука, принудительно обновляем fftSize в ядре
  if (OscConfig.isPowerOn && OscConfig.currentMode === 'sw0') {
    const synth = OscConfig.synth;
    const analyzer = synth && synth.getAnalyzerMain ? synth.getAnalyzerMain() : null;
    if (analyzer) {
      analyzer.fftSize = 1024; // Возвращаем базовый размер буфера
    }
  } else if (!OscConfig.isPowerOn) {
    // Если прибор был выключен — просто перерисовываем чистую серую сетку off
    gridOscillograph(false);
  }
}

/**
 * Инициализация модуля осциллографа
 * Вызывается один раз при загрузке страницы
 */
function initLiteWebSynthOsc(canvasElement, synthInstance, editorInstance) {
  OscConfig.canvas = canvasElement;
  OscConfig.ctx = canvasElement.getContext("2d");
  OscConfig.synth = synthInstance;
  OscConfig.timbreEditor = editorInstance;

  // 1. Устанавливаем статус: прибор изначально выключен
  OscConfig.isPowerOn = false;

  // 2. ГАРАНТИРОВАННЫЙ СТАРТ: Отрисовываем выключенный экран (серая сетка, режим off)
  gridOscillograph(false);

  // 3. Интерактивный тумблер на самом экране холста
  canvasElement.onclick = function() {
    if (OscConfig.isPowerOn) {
      // Клик по включенному экрану -> ВЫКЛЮЧАЕМ
      OscConfig.isPowerOn = false;

      // Останавливаем анимацию, чтобы не грузить процессор
      if (OscConfig.animationFrameId) {
        cancelAnimationFrame(OscConfig.animationFrameId);
        OscConfig.animationFrameId = null;
      }

      // Перерисовываем экран в выключенный режим (false)
      gridOscillograph(false);
    } else {
      // Клик по выключенному экрану -> ВКЛЮЧАЕМ
      OscConfig.isPowerOn = true;

      // Перезапускаем сохраненный до этого режим анимации
      restartOscLoop();
    }
  };
}

/**
 * Единый диспетчер кликов (для кнопок webaudio-switch и текста <p>)
 */
function p_swX_click(mode) {
  // 1. Приводим входящий ID к единому стандарту (например, если пришло "sw1" от переключателя или текста)
  const targetMode = mode.startsWith('p_') ? mode.replace('p_', '') : mode;

  // 2. Устанавливаем текущий режим в конфигурацию осциллографа
  OscConfig.currentMode = targetMode;

  // 3. Синхронизируем визуальное состояние ВСЕХ элементов webaudio-switch в блоке #btns_osc
  const switches = document.querySelectorAll('#btns_osc webaudio-switch');
  switches.forEach(sw => {
    if (sw.id === targetMode) {
      // Включаем нужный переключатель (ставим 1, если он вдруг еще не зажат)
      if (sw.value != 1) sw.value = 1;
    } else {
      // Принудительно гасим и сбрасываем все остальные переключатели в группе
      if (sw.value != 0) sw.value = 0;
    }
  });
  // 4. Перезапускаем цикл отрисовки холста
  restartOscLoop();
}

/**
 * Безопасный перезапуск цикла анимации без накопления фоновых вызовов
 */
function restartOscLoop() {
  if (OscConfig.animationFrameId) {
    cancelAnimationFrame(OscConfig.animationFrameId);
    OscConfig.animationFrameId = null;
  }

  // Переходим в главный цикл распределения графиков
  drawLoop();
}
/**
 * Главный управляющий цикл анимации
 */
function drawLoop() {
  if (!OscConfig.ctx) return;

  // 1. Очищаем canvas и рисуем вашу фирменную сетку-подложку
  gridOscillograph(true);

  // 2. Получаем текущие данные пресета из глобального ядра (как в вашей tblTimbreGM)
  var currentProgData;
  if (typeof curCh !== 'undefined' && curCh == 9) {
    currentProgData = (typeof synth !== 'undefined' && synth.drummap) ? synth.drummap[curNote - 35] : null;
  } else {
    currentProgData = (typeof synth !== 'undefined' && synth.program) ? synth.program[curProg] : null;
  }

  // 3. Ветвление логики на основе ваших РЕАЛЬНЫХ функций
  switch (OscConfig.currentMode) {
    case 'sw0':
      // Ваша родная функция отрисовки живого звука
      drawLiveAudioWave();
      // Перезапуск анимации
      OscConfig.animationFrameId = requestAnimationFrame(drawLoop);
      break;

    case 'sw1':
    case 'sw2':
    case 'sw3':
    case 'sw4':
      // Наша новая функция графика AHDSR
      if (currentProgData && currentProgData.p) {
        drawAHDSRcurve(currentProgData.p);
      }
      break;

    case 'sw5':
      // Ваша родная функция монитора памяти V8
      drawRamToOscilloscope();
      // Перезапуск анимации
      OscConfig.animationFrameId = requestAnimationFrame(drawLoop);
      break;
  }
}

/**
 * АВТОРСКИЙ ДИЗАЙН ЭКРАНА И СЕТКИ ОСЦИЛЛОГРАФА
 * @param {boolean} mode - Включен (true) или Выключен (false)
 */
function gridOscillograph(mode) {
  const ctx = OscConfig.ctx;
  const canvas = OscConfig.canvas;
  if (!ctx || !canvas) return;

  // Сбрасываем глобальные настройки текста к дефолтным (защита от RAM-монитора)
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // Создаем ваш фирменный радиальный градиент свечения ЭЛТ-трубки
  const gradient = ctx.createRadialGradient(90, 90, 40, 90, 90, 120);

  if (true === mode) {
    // Палитра включенного прибора (Благородный бирюзовый эмбиент)
    gradient.addColorStop("0", "#3E9495");
    gradient.addColorStop(".9", "#17494A");
    gradient.addColorStop("1", "#5D5D55");

    // Запускаем CSS-анимацию fadein для включения
    canvas.setAttribute("style", "animation:fadein 1s linear 1 normal forwards; position: absolute; top:42px; left:27px; cursor:pointer;");
  } else {
    // Палитра выключенного, обесточенного прибора (Глубокий серый)
    gradient.addColorStop(".9", "#393935");
    gradient.addColorStop("1", "#5D5D55");

    // Статический стиль без анимации для выключенного состояния
    canvas.setAttribute("style", "position: absolute; top:42px; left:27px; cursor:pointer;");
  }

  // Заливаем холст градиентом подложки
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Рисуем сетку строго по вашему авторскому алгоритму
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#5D5D55"; // Фирменный цвет линий сетки
  ctx.beginPath();

  // Центральная ось X
  ctx.moveTo(0, canvas.height / 2);
  ctx.lineTo(canvas.width, canvas.height / 2);

  // Горизонтальные линии (вверх и вниз от центра)
  for (let i = canvas.height / 2; i < canvas.height; i = i + 15) {
    ctx.moveTo(0, i); ctx.lineTo(canvas.width, i);
  }
  for (let i = canvas.height / 2; i > 0; i = i - 15) {
    ctx.moveTo(0, i); ctx.lineTo(canvas.width, i);
  }

  // Вертикальные линии (влево и вправо от центра)
  for (let i = canvas.width / 2; i < canvas.width; i = i + 15) {
    ctx.moveTo(i, 0); ctx.lineTo(i, canvas.height);
  }
  for (let i = canvas.width / 2; i > 0; i = i - 15) {
    ctx.moveTo(i, 0); ctx.lineTo(i, canvas.height);
  }

  ctx.stroke();
}
/**
 * РЕЖИМ sw0: Отрисовка живой осциллограммы с детектором тишины
 */
function drawLiveAudioWave() {
  const ctx = OscConfig.ctx;
  const synth = OscConfig.synth;
  if (!synth) return;

  const analyzer = synth.getAnalyzerMain ? synth.getAnalyzerMain() : null;
  if (!analyzer) return;

  // Безопасный массив масштабов по горизонтали
  const fftSizes = new Array(4096, 2048, 1024, 512, 256, 128, 64, 32);

  // Применяем масштаб по горизонтали
  analyzer.fftSize = fftSizes[OscConfig.scaleX] || 1024;

  const bufferLength = analyzer.frequencyBinCount;
  const dataArray = new Uint8Array(bufferLength);
  analyzer.getByteTimeDomainData(dataArray);

  // 1. ДЕТЕКТОР ТИШИНЫ: Проверяем, есть ли живой сигнал в буфере
  let isAbsoluteSilence = true;
  for (let i = 0; i < bufferLength; i++) {
    // Если хотя бы один сэмпл отклонился от центральной оси (128)
    // больше чем на минимальный порог шума (например, 1), значит сигнал есть
    if (Math.abs(dataArray[i] - 128) > 1) {
      isAbsoluteSilence = false;
      break; // Сигнал обнаружен, выходим из проверки
    }
  }

  // Если в эфире полная тишина — просто выходим из функции,
  // не рисуя горизонтальную линию по центру холста
  if (isAbsoluteSilence) {
    return;
  }

  // 2. ОТРИСОВКА ЛУЧА (срабатывает только если есть звук)
  const amplitudeScales = {
    "-4": 0.15, "-3": 0.3, "-2": 0.5, "-1": 0.75,
     "0": 1.0,
     "1": 1.5,   "2": 2.0,  "3": 3.0,  "4": 4.0
  };

  const currentAmpMultiplier = amplitudeScales[OscConfig.scaleY] || 1.0;

  ctx.strokeStyle = 'white'; // Белый авторский луч
  ctx.lineWidth = 1;
  ctx.beginPath();

  const sliceWidth = 180 / bufferLength;
  let x = 0;

  for (let i = 0; i < bufferLength; i++) {
    const signal = (dataArray[i] - 128) / 128.0;
    const amplifiedSignal = signal * currentAmpMultiplier;
    const y = 90 + (amplifiedSignal * 90);
    const clampedY = Math.max(0, Math.min(180, y));

    if (i === 0) {
      ctx.moveTo(x, clampedY);
    } else {
      ctx.lineTo(x, clampedY);
    }
    x += sliceWidth;
  }

  ctx.stroke();
}

/**
 * РЕЖИМЫ sw1-sw4: Отрисовка РЕАЛЬНОЙ математической кривой AHDSR
 * @param {number} lineNumber - Номер линии тембра (1 - 4)
 */
function drawAHDSRCurve(lineNumber) {
  const ctx = OscConfig.ctx;
  const editor = OscConfig.timbreEditor;

  if (!editor || !editor[`line${lineNumber}`]) {
    ctx.font = 'normal 12px sans-serif';
    ctx.fillStyle = '#ff5555';
    ctx.textAlign = 'center';
    ctx.fillText(`No data for line ${lineNumber}`, 90, 90);
    return;
  }

  // Получаем объект параметров (prog) и цвет луча
  const prog = editor[`line${lineNumber}`]; // Объект должен содержать .a, .h, .d, .s, .r
  const colors = { 1: "red", 2: "blue", 3: "green", 4: "brown" };
  const color = colors[lineNumber] || "#00E5FF";

  ctx.textAlign = 'left';

  // 1. ОТРИСОВКА ОСЕЙ КООРДИНАТ (Ваш фирменный стиль)
  ctx.beginPath();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "white";

  // Ось X (Время)
  ctx.moveTo(15, 90); ctx.lineTo(180, 90);
  ctx.lineTo(170, 88); ctx.lineTo(170, 92); ctx.lineTo(180, 90);
  ctx.fillStyle = "#C3C3C3";
  ctx.font = "normal 10px sans-serif";
  ctx.fillText("sec", 160, 100);

  // Ось Y (Уровень)
  ctx.moveTo(15, 90); ctx.lineTo(15, 15);
  ctx.lineTo(15, 5);  ctx.lineTo(13, 15); ctx.lineTo(17, 15); ctx.lineTo(15, 5);
  ctx.fillText("dB", 1, 10);
  ctx.stroke();

  // 2. МАТЕМАТИЧЕСКИЙ РАСЧЕТ РЕАЛЬНЫХ ТОЧЕК
  // Преобразуем входящие значения в числа. Если они пустые, ставим 0.
  const aVal = parseFloat(prog.a) || 0; // Время атаки в секундах
  const hVal = parseFloat(prog.h) || 0; // Время удержания в секундах
  const dVal = parseFloat(prog.d) || 0; // Время спада в секундах
  const sVal = parseFloat(prog.s) || 0; // Уровень сустейна (0.0 - 1.0)
  const rVal = parseFloat(prog.r) || 0; // Время затухания в секундах

  // Коэффициент масштабирования времени: 50 пикселей = 1 секунда
  const timeScale = 50;
  const startX = 15; // Начало координат по оси X

  // Вычисляем точные координаты X для каждой стадии
  const attackX  = startX + (aVal * timeScale);
  const holdX    = attackX + (hVal * timeScale);
  const decayX   = holdX + (dVal * timeScale);
  const sustainX = decayX + 30; // Фиксированная длина полки сустейна (30px) для наглядности
  const releaseX = sustainX + (rVal * timeScale);

  // Ограничиваем график по правому краю холста (175px), чтобы линии не вылетали за стрелочку
  const clampX = (x) => Math.min(175, x);

  // Вычисляем координату Y для уровня Sustain (рабочий диапазон от 15px до 90px = 75px высоты)
  // sVal = 1.0 -> Y = 15 (вершина), sVal = 0.0 -> Y = 90 (дно оси)
  const sustainY = 90 - (Math.max(0, Math.min(1, sVal)) * 75);

  // 3. ОТРИСОВКА РЕАЛЬНОЙ КРИВОЙ AHDSR
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2; // Чуть утолщаем линию луча для красоты

  ctx.moveTo(startX, 90);                         // 1. Старт из нуля (15, 90)
  ctx.lineTo(clampX(attackX), 15);                // 2. Пик Атаки (громкость 100% = Y 15)
  ctx.lineTo(clampX(holdX), 15);                  // 3. Конец Удержания (Hold)
  ctx.lineTo(clampX(decayX), sustainY);           // 4. Спад до уровня Сустейна (Decay)
  ctx.lineTo(clampX(sustainX), sustainY);         // 5. Удержание ноты (Sustain)
  ctx.lineTo(clampX(releaseX), 90);               // 6. Полное затухание в ноль (Release)
  ctx.stroke();

  // 4. ТЕКСТОВЫЙ ВЫВОД ПАРАМЕТРОВ (Ваши оригинальные координаты)
  ctx.fillStyle = "#C3C3C3";
  ctx.font = "normal 12px sans-serif";

  ctx.fillText("Attack :", 15, 118);  ctx.fillText(aVal.toFixed(2), 75, 118);
  ctx.fillText("Hold :", 15, 131);    ctx.fillText(hVal.toFixed(2), 75, 131);
  ctx.fillText("Decay :", 15, 143);   ctx.fillText(dVal.toFixed(2), 75, 143);
  ctx.fillText("Sustain :", 15, 156); ctx.fillText(sVal.toFixed(2), 75, 156);
  ctx.fillText("Release :", 15, 169); ctx.fillText(rVal.toFixed(2), 75, 169);
}
/**
 * РЕЖИМ sw5: Отрисовка графиков использования памяти (RAM) под сетку
 */
function drawRamToOscilloscope() {
  const ctx = OscConfig.ctx;
  const rState = OscConfig.ram;

  // Безопасное получение объекта памяти с поддержкой альтернативных браузеров
  const memory = (window.performance && window.performance.memory) ? window.performance.memory : null;

  // Если браузер не поддерживает API памяти (например, Firefox или iOS Safari)
  if (!memory) {
    ctx.font = 'normal 12px sans-serif';
    ctx.fillStyle = '#ff5555';
    ctx.textAlign = 'center';
    ctx.fillText("RAM Monitor unsupported", 90, 85);
    ctx.fillText("in this browser", 90, 105);

    // Рисуем нижнюю плашку разделителя, чтобы интерфейс не ломался визуально
    drawRamSeparator(ctx);
    return;
  }

  // Переводим байты в Мегабайты
  const usedMB = memory.usedJSHeapSize / 1024 / 1024;
  const limitMB = memory.jsHeapSizeLimit / 1024 / 1024;

  // Считаем изменение (дельту) памяти между кадрами
  if (rState.lastUsed > 0) {
    rState.delta = usedMB - rState.lastUsed;
  }
  rState.lastUsed = usedMB;

  // Фиксируем пиковое значение
  if (usedMB > rState.maxPeak) {
    rState.maxPeak = usedMB;
  }

  // Записываем точку в историю
  rState.history.push(usedMB);
  if (rState.history.length > rState.maxLength) {
    rState.history.shift();
  }

  // Масштабирование Y под рабочую зону холста (верхние 10 клеток = 150px)
  const getY = (mbValue) => {
    const y = 150 - (mbValue / limitMB) * 150;
    return Math.max(0, Math.min(150, y));
  };

  // 1. Отрисовка масштаба сетки (1 клетка = 10% лимита кучи V8)
  const mbPerCell = (limitMB / 10).toFixed(0);
  ctx.font = 'normal 10px sans-serif';
  ctx.fillStyle = '#CACACA';
  ctx.textAlign = 'left';
  ctx.fillText(`1[#] ≈ ${mbPerCell} Mb`, 55, 13);

  // 2. Линия пикового значения памяти (Красный пунктир на всю ширину)
  if (rState.maxPeak > 0) {
    const peakY = getY(rState.maxPeak);
    ctx.strokeStyle = 'red';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]); // Задаем красивый пунктир
    ctx.beginPath();
    ctx.moveTo(0, peakY);
    ctx.lineTo(180, peakY);
    ctx.stroke();
    ctx.setLineDash([]); // Сразу сбрасываем пунктир, чтобы не портить другие линии
  }

  // 3. Отрисовка графика динамики RAM (Желтая линия)
  if (rState.history.length > 1) {
    ctx.strokeStyle = 'yellow';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < rState.history.length; i++) {
      // Индекс 'i' выступает в роли координаты X напрямую (шаг 1px)
      if (i === 0) {
        ctx.moveTo(i, getY(rState.history[i]));
      } else {
        ctx.lineTo(i, getY(rState.history[i]));
      }
    }
    ctx.stroke();
  }

  // 4. Отрисовка нижнего интерфейса статистики (Нижние 2 клетки холста)
  drawRamSeparator(ctx);

  // Гасим мерцание цифр: обновляем текстовые значения RAM раз в 30 кадров
  if (rState.updateTimer <= 0) {
    rState.lastDisplayed = usedMB;
    rState.updateTimer = 30;
  } else {
    rState.updateTimer--;
  }

  ctx.font = 'normal 12px sans-serif';
  ctx.fillStyle = (usedMB > 1000) ? '#ff5555' : '#CACACA';
  ctx.fillText(`RAM: ${rState.lastDisplayed.toFixed(0)}Mb`, 5, 165);

  ctx.fillStyle = '#CACACA';
  ctx.fillText(`PEAK: ${rState.maxPeak.toFixed(0)} Mb`, 90, 165);

  // 5. Логика детектора работы сборщика мусора (Garbage Collector)
  const currentTime = Date.now();

  if (currentTime >= rState.freezeUntil) {
    if (rState.delta < -1.0) {
      // Память резко упала — сработал GC очистки памяти!
      rState.lastText = `GC ${rState.delta.toFixed(1)}Mb`;
      rState.lastColor = '#55ff55'; // Яркий зеленый цвет победы над хламом
      rState.freezeUntil = currentTime + 3000; // Замораживаем надпись на 3 секунды
    } else if (rState.delta > 1.0) {
      // Идет активное наполнение буферов или сэмплов
      rState.lastText = `+${rState.delta.toFixed(1)}Mb`;
      rState.lastColor = '#CACACA';
      rState.freezeUntil = currentTime + 2000; // Замораживаем на 2 секунды
    } else {
      // Состояние стабильного покоя движка
      rState.lastText = ` 0.0Mb`;
      rState.lastColor = '#CACACA';
    }
  }

  // Выводим результат детектора строго по центру нижней строки
  ctx.fillStyle = rState.lastColor;
  ctx.textAlign = 'center';
  ctx.fillText(rState.lastText, 90, 176); // Координата X=90 — это точный центр холста 180px
}

/**
 * Вспомогательный жесткий сепаратор на уровне 150px
 */
function drawRamSeparator(ctx) {
  ctx.strokeStyle = '#939393';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 150);
  ctx.lineTo(180, 150);
  ctx.stroke();
}

function drawAHDSRcurve(pArray) {
  const canvas = document.getElementById('canvas_osc');
  if (!canvas || !pArray || pArray.length === 0) return;

  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;

  // --- КРИТИЧЕСКИЙ ФИКС: Очищаем весь экран перед каждым новым рендером ---
  gridOscillograph(true);

  // 3. Динамически определяем индекс слоя (0 для sw1, 1 для sw2 и т.д.)
  const modeString = OscConfig.currentMode || 'sw1';
  const layerIndex = parseInt(modeString.replace('sw', ''), 10) - 1;

  // --- ТОЧЕЧНОЕ ДОБАВЛЕНИЕ: ОПРЕДЕЛЕНИЕ ЦВЕТА ИЗ HTML СЕЛЕКТОРА ---
  let myColor = "#00ffcc"; // Дефолтный бирюзовый
  let myGlow = "rgba(0, 255, 204, 0.15)"; // Дефолтный градиент

  const activeSwitch = document.getElementById(modeString);
  if (activeSwitch) {
    const colorsAttr = activeSwitch.getAttribute('colors');
    if (colorsAttr) {
      if (colorsAttr.includes('red')) {
        myColor = '#ff4444';
        myGlow = 'rgba(255, 68, 68, 0.15)';
      } else if (colorsAttr.includes('blue')) {
        myColor = '#3399ff';
        myGlow = 'rgba(51, 153, 255, 0.15)';
      } else if (colorsAttr.includes('green')) {
        myColor = '#33cc66';
        myGlow = 'rgba(51, 204, 102, 0.15)';
      } else if (colorsAttr.includes('brown')) {
        myColor = '#d2691e';
        myGlow = 'rgba(210, 105, 30, 0.15)';
      }
    }
  }
  // ----------------------------------------------------------------

  // Извлекаем конкретный объект осциллятора (слоя) из массива pArray
  const activeLayer = pArray[layerIndex];
  if (!activeLayer) {
    ctx.fillStyle = '#ff3366';
    ctx.font = '14px monospace';
    ctx.fillText(`No active layer data for SW ${layerIndex + 1}`, 20, H / 2);
    return;
  }

  // 4. Получаем параметры, которые были сохранены функцией tblTimbreGM
  const a = parseFloat(activeLayer.a || 0); // Attack
  const h = parseFloat(activeLayer.h || 0); // Hold
  const d = parseFloat(activeLayer.d || 0); // Decay
  const s = parseFloat(activeLayer.s || 0); // Sustain
  const r = parseFloat(activeLayer.r || 0); // Release

  const sustainVisualTime = 0.5;
  const totalTime = a + h + d + sustainVisualTime + r;

  if (totalTime === 0) return;

  const getX = (time) => (time / totalTime) * (W - 35) + 15;
  const getY = (level) => H - (level * (H - 35)) - 15;

  // 5. Отрисовка геометрии кривой AHDSR
  ctx.beginPath();
  ctx.strokeStyle = myColor;
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';

  let currentTime = 0;

  ctx.moveTo(getX(currentTime), getY(0));
  currentTime += a;
  ctx.lineTo(getX(currentTime), getY(1.0));
  currentTime += h;
  ctx.lineTo(getX(currentTime), getY(1.0));
  currentTime += d;
  ctx.lineTo(getX(currentTime), getY(s));
  currentTime += sustainVisualTime;
  ctx.lineTo(getX(currentTime), getY(s));
  currentTime += r;
  ctx.lineTo(getX(currentTime), getY(0));

  ctx.stroke();

  // 6. Градиентная неоновая заливка под получившейся кривой
  ctx.lineTo(getX(currentTime), getY(0));
  ctx.lineTo(getX(0), getY(0));
  const gradient = ctx.createLinearGradient(0, 0, 0, H);
  gradient.addColorStop(0, myGlow);
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = gradient;
  ctx.fill();

  // 7. Индикатор выбранного слоя в правом верхнем углу холста
  ctx.fillStyle = myColor;
  ctx.font = 'bold 11px monospace';
  ctx.fillText(modeString.toUpperCase(), W - 50, 25);
}
