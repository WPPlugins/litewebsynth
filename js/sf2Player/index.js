/**
 * Description: This library is able to play soundfonts (sf2 files) with the Web Audio API..
 *
 * @package     LiteWebSynth
 * @category    module js
 * @author      felixroos <https://github.com>
 * @modification Improved by LiteWebSynth Team (Fixed loop offsets & Web Audio API sizing)
 * @license     GPL-2.0-or-later
 */

var bufNode;
var volNode;
var panNode;

function applyOptions(ctx, source, out, options) {
  let { time = ctx.currentTime } = options
  const {
    midi,
    start,
    vel = 0.3,
    vol = 0.3,
    exp = 0,
    pan = 0,
    startLoop,
    endLoop,
    sampleRate,
    originalPitch,
    pitchCorrection,
    type,
    sampleModes = 0,
    overridingRootKey,
    fineTune = 0,
    startloopAddrsOffset = 0,
    startloopAddrsCoarseOffset = 0,
    endloopAddrsOffset = 0,
    endloopAddrsCoarseOffset = 0,
    delayVolEnv = -12000,
    attackVolEnv = -12000,
    holdVolEnv = -12000,
    decayVolEnv = -12000,
    sustainVolEnv = 0,
    releaseVolEnv = -12000,
    ...rest
  } = options

  const rootKey =
    overridingRootKey !== undefined && overridingRootKey !== -1
      ? overridingRootKey
      : originalPitch

  const baseDetune = 100 * rootKey + pitchCorrection - fineTune
  const cents = midi * 100 - baseDetune
  const playbackRate = 1.0 * Math.pow(2, cents / 1200)

  source.playbackRate.value = playbackRate

  // =========================================================
  // ИСПРАВЛЕННЫЙ РАСЧЕТ ПЕТЕЛЬ ДЛЯ ВЫРЕЗАННЫХ ЧЕРЕЗ BLOB СЭМПЛОВ
  // =========================================================

  // Рассчитываем точные локальные индексы с учетом Coarse и Fine оффсетов генераторов SoundFont
  const finalLocalLoopStart = startLoop + startloopAddrsOffset + (startloopAddrsCoarseOffset * 32768);
  const finalLocalLoopEnd = endLoop + endloopAddrsOffset + (endloopAddrsCoarseOffset * 32768);

  // Режим 1 — непрерывный луп, Режим 3 — луп до момента отпускания клавиши (Note Off)
  if ((sampleModes === 1 || sampleModes === 3) && finalLocalLoopEnd > finalLocalLoopStart) {
    const bufferLengthSamples = source.buffer.length;

    // Переводим локальные точки петли в секунды Web Audio API
    if (finalLocalLoopEnd <= bufferLengthSamples) {
      source.loopStart = finalLocalLoopStart / sampleRate;
      source.loopEnd = finalLocalLoopEnd / sampleRate;
      source.loop = true;
    } else {
      // Страховка на случай, если генераторы вытолкнули петлю за физический край буфера
      source.loopStart = finalLocalLoopStart / sampleRate;
      source.loopEnd = bufferLengthSamples / sampleRate;
      source.loop = true;
    }
  }

  // Запоминаем режим 3, чтобы корректно отработать фазу затухания
  if (sampleModes === 3) {
    source.isSampleMode3 = true;
  }

  const unimplemented = Object.keys(rest).filter(
    k => !["name", "instrument", "keyRange", "sampleID", "end"].includes(k)
  )

  const volume = ctx.createGain()

  const volEnv = [
    time,
    0,
    tc2s(vel)*vol*exp,
    tc2s(delayVolEnv),
    tc2s(attackVolEnv),
    tc2s(holdVolEnv),
    tc2s(decayVolEnv),
    sustainVolEnv >= 960 ? 0 : 1 - normalizePermille(sustainVolEnv),
    tc2s(releaseVolEnv)
  ]
  const release = volume.gain.dahdsr(...volEnv)
  const panner = ctx.createStereoPanner()
  panner.pan.value = pan / 1000

  source.connect(volume)
  volume.connect(panner)
  panner.connect(out)

  source.start(time)

  bufNode=source;
  volNode=volume;
  panNode=panner;

  return (end = ctx.currentTime) => {
    // Если это был режим 3, отключаем петлю при Note Off, чтобы нота плавно ушла в оригинальный "хвост" записи
    if (source.isSampleMode3) {
      source.loop = false;
    }
    source.stop(end + tc2s(releaseVolEnv))
    release(end)
  }
}

function getBufferSourceFromSample(ctx, sample, out, options = {}) {
  const { header, data: int16 } = sample

  // Предохранитель: если сэмпл пустой, создаем микро-тишину, чтобы синтезатор не падал
  if (!int16 || int16.length === 0) {
    const emptyBuffer = ctx.createBuffer(1, 1, header.sampleRate || 44100);
    const source = ctx.createBufferSource();
    source.buffer = emptyBuffer;
    return applyOptions(ctx, source, out, { ...header, ...options });
  }

  // Преобразуем 16-битный Int16Array в 32-битный Float32Array для Web Audio API
  const float32 = new Float32Array(int16.length)
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768
  }

  const buffer = ctx.createBuffer(1, float32.length, header.sampleRate)
  const channelData = buffer.getChannelData(0)
  channelData.set(float32)

  const source = ctx.createBufferSource()
  source.buffer = buffer

  options = { ...header, ...options } // Объединяем статические заголовки сэмплов с динамическими параметрами зоны
  return applyOptions(ctx, source, out, options)
}

function readableGenerators(unreadable) {
  return Object.fromEntries(
    Object.entries(unreadable).map(([key, value]) => {
      const name = generators[key]
      if (["keyRange", "velRange"].includes(name)) {
        return [name, value.range]
      }
      return [name, value.value]
    })
  )
}
const isActiveZone = (zone, midi) =>
  !zone.keyRange || (zone.keyRange.lo <= midi && midi <= zone.keyRange.hi)

const mergeGenerators = (preset, instrument, izone, pzone) => {
  Object.fromEntries(
    Object.entries(generators).map(([index, key]) => [
      key,
      getGeneratorValue(parseInt(index), izone, instrument, pzone, preset)
    ])
  )
}

const getActiveZones = (preset, midi) => {
  // console.log('preset', preset);
  const activeZones = preset.zones
    .filter(pzone => isActiveZone(pzone, midi) && pzone.instrument)
    .map(pzone => {
      return pzone.instrument.zones
        .filter(izone => isActiveZone(izone, midi))
        .map(izone => {
          const mergedGenerators = getGeneratorValues(izone, pzone, preset)
          // console.log('generators', mergedGenerators);
          return {
            ...izone,
            mergedGenerators: mergedGenerators
          }
        })
    })
    .flat()
  // console.log('activeZones', activeZones);
  return activeZones
}

// 1. Добавляем ключевое слово async к функции плеера
const startPresetNote = async (ctx, preset, midi, vel, vol, exp, out, time = ctx.currentTime) => {
  const zones = getActiveZones(preset, midi)

  // 2. Асинхронно подгружаем данные для каждой активной зоны ноты
  for (const zone of zones) {
    if (zone.sample && !zone.sample.data) {
      // Проверяем: если у сэмпла есть ваш оптимизированный метод getAudioData
      if (typeof zone.sample.getAudioData === 'function') {
        // Мгновенно вырезаем нужный кусочек из Blob на жестком диске и кладем в .data
        zone.sample.data = await zone.sample.getAudioData();
      }
    }
  }

  // 3. Теперь zone.sample.data гарантированно содержит Int16Array!
  // Оригинальная синхронная функция getBufferSourceFromSample отработает идеально.
  const releases = zones.map(zone =>
    getBufferSourceFromSample(ctx, zone.sample, out, {
      ...zone.mergedGenerators,
      midi,
      vel,
      vol,
      exp,
      time,
    })
  )

  return (end = ctx.currentTime) => {
    releases.forEach(release => release(end))
    synth.setAudioNodesSF(bufNode, volNode, panNode)
  }
}
