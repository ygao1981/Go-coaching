/* Browser voice adapter. No audio is recorded or uploaded by this module.
   A browser speech service may use a remote provider; the UI explains that
   before the user chooses speech input or a non-local output voice. */
(function (global) {
  'use strict';
  const synth = global.speechSynthesis;
  const Utterance = global.SpeechSynthesisUtterance;
  const Recognition = global.SpeechRecognition || global.webkitSpeechRecognition;
  const supported = !!(synth && typeof synth.speak === 'function' && typeof Utterance === 'function');
  const recognitionSupported = typeof Recognition === 'function';
  const listeners = new Set();
  const stored = key => { try { return global.localStorage?.getItem(key); } catch (_) { return null; } };
  const save = (key, value) => { try { global.localStorage?.setItem(key, String(value)); } catch (_) { /* Private mode can reject storage. */ } };
  let preferredVoice = stored('gocoach.voice.voiceId') || '';
  const savedRate = Number(stored('gocoach.voice.rate'));
  let rate = savedRate >= 0.7 && savedRate <= 1.3 ? savedRate : 1;
  let enabled = false, speaking = false, listening = false, context = '', message = '';
  let voices = [], selectedVoice = null, lastText = '', lastContext = '';
  let speechGeneration = 0, recognitionGeneration = 0, utterance = null, recognition = null;

  function voiceId(voice) {
    return [voice.voiceURI || voice.name || '', voice.lang || '', voice.name || '', voice.localService === true ? 'local' : 'remote'].join('|');
  }
  function state() {
    return { supported, enabled, speaking, listening, recognitionSupported,
      voices: voices.map(voice => ({ id: voiceId(voice), name: voice.name || '中文声音', lang: voice.lang || 'zh-CN', local: voice.localService === true })),
      voiceId: selectedVoice ? voiceId(selectedVoice) : '', rate, message, context };
  }
  function emit() {
    for (const listener of [...listeners]) {
      try { listener(state()); } catch (_) { /* A view listener cannot prevent cancellation. */ }
    }
  }
  function idleMessage() {
    if (!supported) return '这个浏览器不支持朗读。可以继续阅读屏幕上的讲解。';
    if (!enabled) return '点击“开启语音”后才会朗读。';
    if (!selectedVoice) return '正在等待浏览器提供中文声音。若一直没有，请在 Windows 添加中文语音后重新打开浏览器。';
    return '语音已开启。可以朗读当前棋局的讲解。';
  }
  function refreshVoices() {
    if (supported) {
      let available = [];
      try { available = synth.getVoices() || []; } catch (_) { /* Voices may arrive later. */ }
      const seen = new Set();
      voices = Array.from(available).filter(voice => {
        if (!/^(zh|cmn)(?:[-_]|$)/i.test(voice.lang || '')) return false;
        const id = voiceId(voice);
        if (seen.has(id)) return false;
        seen.add(id); return true;
      }).sort((a, b) => {
        const mainland = value => /^(zh|cmn)[-_](CN|Hans)(?:[-_]|$)/i.test(value.lang || '') ? 0 : 1;
        return mainland(a) - mainland(b) || Number(b.localService === true) - Number(a.localService === true) || String(a.name).localeCompare(String(b.name));
      });
      selectedVoice = voices.find(voice => voiceId(voice) === preferredVoice) ||
        voices.find(voice => selectedVoice && voiceId(voice) === voiceId(selectedVoice)) || voices[0] || null;
    }
    if (!speaking && !listening) message = idleMessage();
    emit();
    return state().voices;
  }
  function cancelSpeech() {
    speechGeneration += 1;
    utterance = null;
    speaking = false;
    if (supported) { try { synth.cancel(); } catch (_) { /* State still expires old callbacks. */ } }
  }
  function abortRecognition() {
    recognitionGeneration += 1;
    const active = recognition;
    recognition = null;
    listening = false;
    if (active) { try { active.abort(); } catch (_) { /* Already ended. */ } }
  }
  function enable() {
    if (!supported) { enabled = false; message = idleMessage(); emit(); return false; }
    enabled = true;
    refreshVoices();
    // Do not queue anything here: voiceschanged must never replay an old board.
    return true;
  }
  function disable() {
    cancelSpeech(); abortRecognition(); enabled = false;
    message = idleMessage(); emit();
  }
  function setContext(key) {
    const next = key == null ? '' : String(key);
    if (next === context) return;
    cancelSpeech(); abortRecognition();
    context = next; lastText = ''; lastContext = '';
    message = idleMessage(); emit();
  }
  function stop() {
    cancelSpeech();
    message = listening ? '正在听一个落点。也可以停止后键入。' : '已停止朗读。可以点击“重听”再听当前讲解。';
    emit();
  }
  function setVoice(id) {
    const voice = voices.find(value => voiceId(value) === id);
    if (!voice) { message = '这个声音目前不可用，请重新选择中文声音。'; emit(); return false; }
    cancelSpeech(); selectedVoice = voice; preferredVoice = id;
    save('gocoach.voice.voiceId', id);
    if (!listening) message = idleMessage();
    emit(); return true;
  }
  function setRate(value) {
    const next = Number(value);
    if (!Number.isFinite(next)) return false;
    rate = Math.min(1.3, Math.max(0.7, next));
    save('gocoach.voice.rate', rate);
    cancelSpeech();
    if (!listening) message = idleMessage();
    emit(); return true;
  }
  function segments(text) {
    // Keeping each utterance short also lets Stop take effect between sentences.
    const sentences = text.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/g) || [text];
    const result = [];
    for (const sentence of sentences) {
      let remaining = Array.from(sentence.trim());
      while (remaining.length) {
        let length = Math.min(90, remaining.length);
        if (remaining.length > 90) {
          for (let at = length - 1; at >= 35; at -= 1) {
            if ('，,、：: '.includes(remaining[at])) { length = at + 1; break; }
          }
        }
        const part = remaining.splice(0, length).join('').trim();
        if (part) result.push(part);
      }
    }
    return result;
  }
  function speak(text, key) {
    if (String(key == null ? '' : key) !== context) return false;
    if (!enabled || !supported) { message = idleMessage(); emit(); return false; }
    if (typeof text !== 'string' || !text.trim()) { message = '当前没有可以朗读的讲解。'; emit(); return false; }
    if (text.length > 8000) { message = '这段讲解过长，请分段阅读或朗读。'; emit(); return false; }
    if (!selectedVoice) { refreshVoices(); if (!selectedVoice) return false; }
    const parts = segments(text);
    if (!parts.length) return false;
    cancelSpeech(); abortRecognition();
    lastText = text.trim(); lastContext = context;
    const generation = speechGeneration, speechContext = context, voice = selectedVoice, speed = rate;
    const current = () => generation === speechGeneration && speechContext === context && enabled;
    function fail(error) {
      if (!current()) return;
      cancelSpeech();
      message = error === 'not-allowed' ? '浏览器尚未允许朗读，请点击“重听”或重新开启语音。' :
        '这次朗读没有成功。可以换一个中文声音，或阅读屏幕上的讲解。';
      emit();
    }
    function play(index) {
      if (!current()) return false;
      let next;
      try { next = new Utterance(parts[index]); } catch (_) { fail(); return false; }
      next.voice = voice; next.lang = voice.lang || 'zh-CN'; next.rate = speed; next.pitch = 1; next.volume = 1;
      utterance = next; speaking = true; message = '正在朗读当前讲解。';
      next.onend = () => {
        if (!current() || utterance !== next) return;
        if (index + 1 < parts.length) { play(index + 1); return; }
        utterance = null; speaking = false; message = '朗读完成。可以继续思考或点击“重听”。'; emit();
      };
      next.onerror = event => { if (utterance === next) fail(event?.error); };
      emit();
      if (!current()) return false;
      try { synth.speak(next); return true; } catch (_) { fail(); return false; }
    }
    return play(0);
  }
  function repeat(key) {
    const requested = String(key == null ? '' : key);
    if (requested !== context || requested !== lastContext || !lastText) return false;
    return speak(lastText, requested);
  }
  function recognitionError(error) {
    const messages = {
      'not-allowed': '浏览器没有允许使用麦克风。可以在地址栏修改权限，或直接键入落点。',
      'service-not-allowed': '这个浏览器没有允许语音识别服务，请直接键入落点。',
      'audio-capture': '没有找到可用的麦克风，请检查设备，或直接键入落点。',
      'no-speech': '没有听到清楚的落点。可以重试，或直接键入。',
      'network': '语音识别服务连接失败；浏览器可能需要联网识别。请稍后重试，或直接键入落点。',
      'language-not-supported': '这个浏览器的识别服务暂不支持所选中文，请直接键入落点。',
      'aborted': '语音识别已停止，可以重新尝试或键入落点。',
    };
    return messages[error] || '语音识别没有完成。请重试，或直接键入落点。';
  }
  function startListening(options = {}) {
    const requested = String(options.context == null ? '' : options.context);
    if (requested !== context) return false;
    const reportError = text => { if (typeof options.onError === 'function') { try { options.onError(text); } catch (_) { /* UI handles its own failure. */ } } };
    if (!recognitionSupported) {
      message = '这个浏览器不支持语音识别，请直接键入落点。'; emit(); reportError(message); return false;
    }
    cancelSpeech(); abortRecognition();
    const generation = recognitionGeneration, recordingContext = context;
    const current = () => generation === recognitionGeneration && recordingContext === context;
    let active;
    try { active = new Recognition(); } catch (_) {
      message = '语音识别无法启动，请直接键入落点。'; emit(); reportError(message); return false;
    }
    recognition = active; listening = true;
    active.lang = 'zh-CN'; active.continuous = false; active.interimResults = false; active.maxAlternatives = 1;
    active.onstart = () => { if (current()) { listening = true; message = '正在听一个落点，例如“黑D4”。说完后请核对识别结果。'; emit(); } };
    active.onresult = event => {
      if (!current() || recognition !== active) return;
      const results = event?.results;
      if (!results) return;
      for (let index = event.resultIndex || 0; index < results.length; index += 1) {
        if (!results[index].isFinal) continue;
        const text = String(results[index][0]?.transcript || '').trim();
        if (!text) continue;
        abortRecognition();
        const completedGeneration = recognitionGeneration;
        message = '已识别文字，请核对落点后确认录入。'; emit();
        if (completedGeneration === recognitionGeneration && recordingContext === context && typeof options.onText === 'function') {
          try { options.onText(text); } catch (_) { /* A parser/view error must not restart the microphone. */ }
        }
        return;
      }
    };
    active.onerror = event => {
      if (!current()) return;
      const text = recognitionError(event?.error);
      abortRecognition(); const completedGeneration = recognitionGeneration;
      message = text; emit();
      if (completedGeneration === recognitionGeneration && recordingContext === context) reportError(text);
    };
    active.onend = () => {
      if (!current()) return;
      abortRecognition(); message = '识别已经结束。如果没有识别出落点，可以重试或键入。'; emit();
    };
    message = '正在启动麦克风，请在浏览器提示中确认权限。'; emit();
    if (!current()) return false;
    try { active.start(); return true; } catch (_) {
      if (!current()) return false;
      abortRecognition(); message = '语音识别无法启动，请检查浏览器权限，或直接键入落点。'; emit(); reportError(message); return false;
    }
  }
  function stopListening() {
    abortRecognition();
    message = speaking ? '正在朗读当前讲解。' : '已停止语音识别。可以直接键入落点。'; emit();
  }
  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    try { listener(state()); } catch (_) { /* Later updates remain available. */ }
    return () => listeners.delete(listener);
  }

  if (supported && typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', refreshVoices);
  else if (supported) {
    const previous = synth.onvoiceschanged;
    synth.onvoiceschanged = event => { if (typeof previous === 'function') previous.call(synth, event); refreshVoices(); };
  }
  if (typeof global.addEventListener === 'function') global.addEventListener('pagehide', () => {
    cancelSpeech(); abortRecognition(); enabled = false; lastText = ''; lastContext = ''; message = idleMessage(); emit();
  });
  refreshVoices();
  global.GoCoachVoice = Object.freeze({ state, subscribe, enable, disable, setContext, stop, setVoice,
    setRate, refreshVoices, speak, repeat, startListening, stopListening });
})(window);
