/* Deterministic browser API doubles. This does not test audio output, installed
   Windows voices, microphone hardware, or a browser's recognition service. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/voice.js', import.meta.url), 'utf8');
const chinese = { voiceURI: 'local-cn', name: '中文本机', lang: 'zh-CN', localService: true };
const online = { voiceURI: 'remote-cn', name: '中文在线', lang: 'cmn-CN', localService: false };
const english = { voiceURI: 'local-en', name: 'English', lang: 'en-US', localService: true };
const taiwan = { voiceURI: 'local-tw', name: '繁體中文', lang: 'zh-TW', localService: true };
function make({ speech = true, recognition = true, voices = [chinese], storage = new Map(), throwingStorage = false } = {}) {
  let available = voices, cancels = 0;
  const events = new Map(), page = new Map(), spoken = [], instances = [];
  class Utterance { constructor(text) { this.text = text; } }
  class Recognition {
    constructor() { this.starts = 0; this.aborts = 0; instances.push(this); }
    start() { this.starts += 1; this.onstart?.(); }
    abort() { this.aborts += 1; this.onend?.(); }
    result(text, isFinal = true) {
      const result = [{ transcript: text }]; result.isFinal = isFinal;
      this.onresult?.({ resultIndex: 0, results: [result] });
    }
  }
  const window = {
    localStorage: { getItem(key) { if (throwingStorage) throw new Error('blocked'); return storage.get(key) ?? null; }, setItem(key, value) { if (throwingStorage) throw new Error('blocked'); storage.set(key, value); } },
    addEventListener(type, handler) { page.set(type, handler); },
    ...(speech ? { speechSynthesis: { getVoices: () => available, speak(value) { spoken.push(value); }, cancel() { cancels += 1; }, addEventListener(type, handler) { events.set(type, handler); } }, SpeechSynthesisUtterance: Utterance } : {}),
    ...(recognition ? { webkitSpeechRecognition: Recognition } : {}),
  };
  vm.runInContext(source, vm.createContext({ window }), { filename: 'web/voice.js' });
  return { voice: window.GoCoachVoice, spoken, instances, storage, page,
    setVoices(value) { available = value; events.get('voiceschanged')?.(); }, cancels: () => cancels };
}
const checks = [];
{
  const { voice, instances } = make({ speech: false, recognition: false });
  assert.equal(voice.state().supported, false);
  assert.equal(voice.enable(), false);
  assert.equal(voice.speak('试读', ''), false);
  let error;
  assert.equal(voice.startListening({ context: '', onError: text => { error = text; } }), false);
  assert.match(error, /键入/);
  assert.equal(instances.length, 0);
  checks.push('missing browser APIs fall back to visible text and typing');
}
{
  const app = make({ voices: [] });
  app.voice.setContext('board:1');
  assert.equal(app.voice.state().enabled, false);
  assert.equal(app.voice.speak('未开启', 'board:1'), false);
  assert.equal(app.voice.enable(), true);
  assert.match(app.voice.state().message, /等待.*中文声音/);
  assert.equal(app.voice.speak('没有声音不能播放', 'board:1'), false);
  app.setVoices([english, taiwan, online, chinese]);
  assert.equal(app.voice.state().voices.length, 3);
  assert.equal(app.voice.state().voices[0].lang, 'zh-CN');
  assert.equal(app.voice.state().voices.find(value => value.name === online.name).local, false);
  assert.equal(app.spoken.length, 0, 'voiceschanged must not automatically replay text');
  assert.equal(app.voice.speak('现在可以。', 'board:1'), true);
  assert.equal(app.spoken[0].voice, chinese);
  checks.push('Chinese voices may arrive later without autoplay; local/remote flag is retained');
}
{
  const app = make(); app.voice.enable(); app.voice.setContext('board:1');
  assert.equal(app.voice.speak('第一句。第二句。第三句。', 'board:1'), true);
  assert.equal(app.spoken.length, 1);
  const first = app.spoken[0];
  first.onend(); assert.equal(app.spoken.length, 2);
  const second = app.spoken[1]; app.voice.stop(); second.onend(); first.onend();
  assert.equal(app.spoken.length, 2, 'cancelled callbacks cannot enqueue remaining sentences');
  assert.equal(app.voice.state().speaking, false);
  assert.equal(app.voice.repeat('board:1'), true, 'Stop retains current text');
  app.voice.setContext('board:2');
  const count = app.spoken.length;
  app.spoken.at(-1).onend();
  assert.equal(app.voice.speak('旧内容', 'board:1'), false);
  assert.equal(app.voice.repeat('board:2'), false, 'New context clears old text');
  assert.equal(app.spoken.length, count);
  checks.push('segmented playback cancels stale callbacks and rejects old context');
}
{
  const app = make(); app.voice.enable(); app.voice.setContext('same');
  app.voice.speak('旧问题。旧后续。', 'same'); const old = app.spoken[0];
  app.voice.speak('新问题。', 'same'); old.onend(); old.onerror({ error: 'not-allowed' });
  assert.equal(app.spoken.length, 2);
  assert.equal(app.voice.state().speaking, true);
  app.spoken[1].onend(); assert.equal(app.voice.state().speaking, false);
  checks.push('new text on the same position supersedes the earlier generation');
}
{
  const app = make(); app.voice.enable(); app.voice.setContext('long');
  app.voice.speak('气'.repeat(195), 'long');
  for (let index = 0; index < app.spoken.length; index += 1) {
    assert.ok(Array.from(app.spoken[index].text).length <= 90); app.spoken[index].onend();
  }
  assert.equal(app.spoken.length, 3);
  assert.equal(app.spoken.map(value => value.text).join(''), '气'.repeat(195));
  checks.push('long text is split into short utterances without dropping characters');
}
{
  const app = make({ voices: [chinese, online] });
  const remote = app.voice.state().voices.find(value => !value.local);
  assert.equal(app.voice.setVoice(remote.id), true);
  app.voice.setRate(9); assert.equal(app.voice.state().rate, 1.3);
  app.voice.setRate(-4); assert.equal(app.voice.state().rate, 0.7);
  app.voice.setRate('bad'); assert.equal(app.voice.state().rate, 0.7);
  app.voice.enable();
  const fresh = make({ voices: [chinese, online], storage: app.storage });
  assert.equal(fresh.voice.state().enabled, false, 'Consent is not persisted');
  assert.equal(fresh.voice.state().voiceId, remote.id);
  assert.equal(fresh.voice.state().rate, 0.7);
  assert.equal(make({ throwingStorage: true }).voice.enable(), true);
  checks.push('only voice and bounded speed persist; storage failure is harmless');
}
{
  const app = make(); app.voice.setContext('board:1'); app.voice.refreshVoices(); app.voice.enable();
  assert.equal(app.instances.length, 0, 'No implicit microphone start during setup');
  let received = [];
  assert.equal(app.voice.startListening({ context: 'old', onText: text => received.push(text) }), false);
  assert.equal(app.instances.length, 0);
  app.voice.speak('请录入。', 'board:1');
  assert.equal(app.voice.startListening({ context: 'board:1', onText: text => received.push(text) }), true);
  const first = app.instances[0];
  assert.equal(first.lang, 'zh-CN'); assert.equal(first.starts, 1);
  assert.equal(first.continuous, false); assert.equal(first.interimResults, false);
  assert.equal(app.voice.state().speaking, false); assert.equal(app.voice.state().listening, true);
  first.result('中间文字', false); assert.deepEqual(received, []);
  first.result(' 黑D4 '); first.result('白Q16');
  assert.deepEqual(received, ['黑D4']); assert.equal(app.voice.state().listening, false);
  app.voice.startListening({ context: 'board:1', onText: text => received.push(text) });
  const stale = app.instances[1]; app.voice.setContext('board:2');
  app.voice.setContext('board:1'); stale.result('黑C3'); stale.onerror({ error: 'network' });
  assert.deepEqual(received, ['黑D4']);
  let navigate = true;
  const unsubscribe = app.voice.subscribe(state => {
    if (navigate && state.message.startsWith('已识别文字')) {
      navigate = false; app.voice.setContext('board:2'); app.voice.setContext('board:1');
    }
  });
  app.voice.startListening({ context: 'board:1', onText: text => received.push(text) });
  app.instances.at(-1).result('白Q16'); unsubscribe();
  assert.deepEqual(received, ['黑D4'], 'Navigation during a state notification also expires the result');
  checks.push('microphone starts only explicitly; one final result; stale and ABA results are discarded');
}
{
  const app = make(); app.voice.setContext('board'); let errors = [];
  for (const code of ['not-allowed', 'network', 'audio-capture', 'no-speech', 'language-not-supported']) {
    app.voice.startListening({ context: 'board', onError: text => errors.push(text) });
    app.instances.at(-1).onerror({ error: code });
    assert.equal(app.voice.state().listening, false); assert.match(errors.at(-1), /键入/);
  }
  app.voice.startListening({ context: 'board', onError: text => errors.push(text) });
  const active = app.instances.at(-1); app.voice.stopListening(); active.onerror({ error: 'aborted' });
  assert.equal(errors.length, 5, 'A requested stop does not surface a later aborted error');
  checks.push('recognition errors explain a typing fallback, and requested abort is quiet');
}
{
  const app = make(); let updates = 0;
  const unsubscribe = app.voice.subscribe(() => { updates += 1; });
  app.voice.enable(); assert.ok(updates >= 2); unsubscribe(); const snapshot = updates;
  app.voice.setContext('page'); app.voice.speak('第一句。第二句。', 'page');
  const old = app.spoken[0]; app.page.get('pagehide')(); old.onend();
  assert.equal(app.voice.state().enabled, false); assert.equal(app.voice.state().speaking, false);
  assert.equal(updates, snapshot); assert.equal(app.spoken.length, 1);
  checks.push('subscriptions unsubscribe and leaving the page cancels all playback');
}
{
  const app = make(); app.voice.enable(); app.voice.setContext('board');
  app.voice.speak('第一句。第二句。', 'board'); const first = app.spoken[0];
  first.onerror({ error: 'not-allowed' }); first.onend();
  assert.equal(app.voice.state().speaking, false); assert.match(app.voice.state().message, /重听/);
  assert.equal(app.spoken.length, 1);
  checks.push('a synthesis error cancels the rest and provides an explicit retry');
}
console.log(`Voice adapter: ${checks.length} deterministic scenario groups passed. Browser audio and cloud recognition were not exercised.`);
for (const check of checks) console.log(`  ✓ ${check}`);
