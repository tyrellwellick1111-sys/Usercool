import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTranscriptionPrompt,
  buildVoicePreviewText,
  buildVoiceStylePersonaInstruction,
  clampSpeechPitch,
  clampSpeechRate,
  clampVoiceSilenceWaitSec,
  classifyMicrophoneError,
  containsDevanagari,
  DEFAULT_VOICE_SETTINGS,
  extractCompleteSpeechSentences,
  filterHindiAndEnglishVoices,
  formatMissingSavedVoiceNotice,
  formatNoVoiceError,
  getInterSentencePauseMs,
  getIstTimePeriod,
  getVoiceSilenceTimeoutMs,
  getVoiceStyleDefaults,
  hasMaleHindiVoice,
  isValidVoiceTranscript,
  MAX_IDLE_MIC_LISTEN_MS,
  MAX_RECOGNITION_SILENT_RESTARTS,
  mergeSpeechTranscriptSegments,
  MISSING_MALE_HINDI_VOICE_MESSAGE,
  normalizeVoiceLanguage,
  normalizeVoiceStyle,
  pickSpeechSynthesisVoice,
  pickSupportedRecorderMimeType,
  resolveSpeechRecognitionLang,
  resolveTtsUtteranceLang,
  resolveVoiceDisplayStatus,
  sanitizeTextForSpeech,
  shouldAutoSpeakReply,
  shouldRestartListeningAfterSpeech,
  shouldSilentlyRestartRecognition,
  splitSpeechSentences,
  splitTextIntoSpeechChunks,
  VOICE_CANCEL_WINDOW_MS,
  VOICE_SILENCE_TIMEOUT_MS,
  VOICE_SILENCE_WAIT_DEFAULT_SEC,
  VOICE_SILENCE_WAIT_MAX_SEC,
  VOICE_SILENCE_WAIT_MIN_SEC,
} from './voiceUtils.ts';

test('normalizeVoiceLanguage and resolveSpeechRecognitionLang handle Hindi and English options', () => {
  assert.equal(normalizeVoiceLanguage('hi-IN'), 'hi-IN');
  assert.equal(normalizeVoiceLanguage('en-IN'), 'en-IN');
  assert.equal(normalizeVoiceLanguage('en-US'), 'en-US');
  assert.equal(normalizeVoiceLanguage('bilingual'), 'bilingual');
  assert.equal(normalizeVoiceLanguage('invalid'), 'bilingual');

  assert.equal(resolveSpeechRecognitionLang('hi-IN'), 'hi-IN');
  assert.equal(resolveSpeechRecognitionLang('en-US'), 'en-US');
  assert.equal(resolveSpeechRecognitionLang('en-IN'), 'en-IN');
  assert.equal(resolveSpeechRecognitionLang('bilingual'), 'en-IN');
});

test('buildTranscriptionPrompt targets Hindi Devanagari, English, or bilingual speech', () => {
  assert.equal(buildTranscriptionPrompt('hi-IN').includes('Devanagari'), true);
  assert.equal(buildTranscriptionPrompt('en-US').includes('English'), true);
  const bilingual = buildTranscriptionPrompt('bilingual');
  assert.equal(bilingual.includes('English') && bilingual.includes('Hindi'), true);
});

test('containsDevanagari and resolveTtsUtteranceLang auto-detect Hindi vs English text', () => {
  assert.equal(containsDevanagari('नमस्ते जार्विस'), true);
  assert.equal(containsDevanagari('Hello Jarvis'), false);
  assert.equal(resolveTtsUtteranceLang('नमस्ते जार्विस, आज का मौसम कैसा है?', 'en-US'), 'hi-IN');
  assert.equal(resolveTtsUtteranceLang('Check my tasks', 'hi-IN'), 'en-IN');
  assert.equal(resolveTtsUtteranceLang('Check my tasks', 'en-US'), 'en-US');
  assert.equal(resolveTtsUtteranceLang('Check my tasks', 'bilingual'), 'en-IN');
});

test('resolveVoiceDisplayStatus reports Listening, Thinking, Speaking, Error, and Voice Ready accurately', () => {
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'listening', voiceError: null, isSending: false }),
    'Listening'
  );
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'recording', voiceError: null, isSending: false }),
    'Listening'
  );
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'transcribing', voiceError: null, isSending: false }),
    'Thinking'
  );
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'idle', voiceError: null, isSending: true }),
    'Thinking'
  );
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'speaking', voiceError: null, isSending: false }),
    'Speaking'
  );
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'error', voiceError: 'Mic denied', isSending: false }),
    'Error'
  );
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'idle', voiceError: 'TTS failed', isSending: false }),
    'Error'
  );
  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'idle', voiceError: null, isSending: false }),
    'Voice Ready'
  );
});

test('classifyMicrophoneError provides helpful recovery steps on permission denial and hardware faults', () => {
  const denied = classifyMicrophoneError({ name: 'NotAllowedError', message: 'Permission denied' });
  assert.equal(denied.denied, true);
  assert.equal(denied.message.includes('Galaxy Tab S9'), true);
  assert.equal(denied.message.includes('Allow Microphone'), true);

  const speechDenied = classifyMicrophoneError({ error: 'not-allowed' });
  assert.equal(speechDenied.denied, true);

  const missing = classifyMicrophoneError({ name: 'NotFoundError' });
  assert.equal(missing.denied, false);
  assert.equal(missing.message.toLowerCase().includes('microphone'), true);
});

test('pickSupportedRecorderMimeType and sanitizeTextForSpeech strip markdown, emojis, symbols, code blocks, and URLs', () => {
  assert.equal(
    pickSupportedRecorderMimeType((m) => m === 'audio/mp4'),
    'audio/mp4'
  );
  assert.equal(
    pickSupportedRecorderMimeType((m) => m.includes('webm')),
    'audio/webm;codecs=opus'
  );
  assert.equal(pickSupportedRecorderMimeType(() => false), 'audio/webm');

  const raw = [
    '### Daily Briefing 🔥🚀',
    '**Tasks** updated! Check [Project Docs](https://example.com/docs?q=1) and https://status.example.org/health or www.google.com — stay @sharp #1.',
    '```ts',
    'const secret = "skip";',
    '```',
    '> Inline `npm test` succeeded.',
    '- Done ✅',
  ].join('\n');

  const cleaned = sanitizeTextForSpeech(raw);
  assert.equal(cleaned.includes('Code block omitted'), true);
  assert.equal(cleaned.includes('Project Docs'), true);
  assert.equal(cleaned.includes('https://'), false);
  assert.equal(cleaned.includes('www.google.com'), false);
  assert.equal(cleaned.includes('**'), false);
  assert.equal(cleaned.includes('###'), false);
  assert.equal(cleaned.includes('`'), false);
  assert.equal(cleaned.includes('🔥'), false);
  assert.equal(cleaned.includes('✅'), false);
  assert.equal(cleaned.includes('@'), false);
  assert.equal(cleaned.includes('#'), false);
});

test('splitTextIntoSpeechChunks splits long Hindi and English replies into bounded sentences', () => {
  const longText = [
    'First sentence checks your workspace tasks and verifies persistence.',
    'Second sentence reviews your pinned memories across the vault cleanly.',
    'नमस्ते जार्विस, आपका तीसरा वाक्य हिन्दी में है।',
    'Fourth sentence summarizes the remaining timeline items so browser synthesis never cuts off mid-response.',
  ].join(' ');

  const chunks = splitTextIntoSpeechChunks(longText, 120);
  assert.equal(chunks.length >= 3, true);
  assert.equal(chunks.every((c) => c.length <= 120), true);
  assert.equal(chunks.some((c) => c.includes('नमस्ते जार्विस')), true);

  const hugeSingleSentence = 'word '.repeat(60).trim();
  const wrapped = splitTextIntoSpeechChunks(hugeSingleSentence, 80);
  assert.equal(wrapped.length >= 3, true);
  assert.equal(wrapped.every((c) => c.length <= 80), true);
});

test('pickSpeechSynthesisVoice selects matching language voice and surfaces missing voice errors', () => {
  const voices = [
    { name: 'Google English India', lang: 'en-IN', voiceURI: 'en-in-uri' },
    { name: 'Google US English', lang: 'en-US', voiceURI: 'en-us-uri' },
    { name: 'Google हिन्दी', lang: 'hi-IN', voiceURI: 'hi-in-uri' },
  ];

  const emptyPick = pickSpeechSynthesisVoice([], 'en-IN');
  assert.equal(emptyPick.voice, null);
  assert.equal(emptyPick.reason, 'no-voices');
  assert.equal(formatNoVoiceError('no-voices', 'en-IN').includes('No speech synthesis voice'), true);

  const hiPick = pickSpeechSynthesisVoice(voices, 'hi-IN', 'en-us-uri');
  assert.equal(hiPick.reason, 'ok');
  assert.equal(hiPick.voice?.lang, 'hi-IN');

  const enPrefPick = pickSpeechSynthesisVoice(voices, 'en-IN', 'en-us-uri');
  assert.equal(enPrefPick.reason, 'ok');
  assert.equal(enPrefPick.voice?.voiceURI, 'en-us-uri');

  const missingHindi = pickSpeechSynthesisVoice(voices.slice(0, 2), 'hi-IN');
  assert.equal(missingHindi.voice, null);
  assert.equal(missingHindi.reason, 'missing-lang-voice');
  assert.equal(formatNoVoiceError('missing-lang-voice', 'hi-IN').includes('Hindi'), true);
});

test('shouldAutoSpeakReply speaks mic replies always and typed replies only when speaker is ON', () => {
  assert.equal(shouldAutoSpeakReply({ fromMic: true, speakerEnabled: false }), true);
  assert.equal(shouldAutoSpeakReply({ fromMic: true, speakerEnabled: true }), true);
  assert.equal(shouldAutoSpeakReply({ fromMic: false, speakerEnabled: true }), true);
  assert.equal(shouldAutoSpeakReply({ fromMic: false, speakerEnabled: false }), false);
});

test('auto-send silence timing constants, pending_send display status, noise filter, and hands-free guard behave accurately', () => {
  assert.equal(VOICE_SILENCE_TIMEOUT_MS, 3000);
  assert.equal(VOICE_SILENCE_WAIT_DEFAULT_SEC, 3);
  assert.equal(VOICE_SILENCE_WAIT_MIN_SEC, 2);
  assert.equal(VOICE_SILENCE_WAIT_MAX_SEC, 8);
  assert.equal(VOICE_CANCEL_WINDOW_MS, 1000);

  assert.equal(
    resolveVoiceDisplayStatus({ voiceStatus: 'pending_send', voiceError: null, isSending: false }),
    'Sending...'
  );

  assert.equal(isValidVoiceTranscript(''), false);
  assert.equal(isValidVoiceTranscript('   '), false);
  assert.equal(isValidVoiceTranscript('a'), false);
  assert.equal(isValidVoiceTranscript('.'), false);
  assert.equal(isValidVoiceTranscript('...'), false);
  assert.equal(isValidVoiceTranscript('a.'), false);
  assert.equal(isValidVoiceTranscript('ok'), true);
  assert.equal(isValidVoiceTranscript('hi'), true);
  assert.equal(isValidVoiceTranscript('जी'), true);
  assert.equal(isValidVoiceTranscript('हाँ'), true);
  assert.equal(isValidVoiceTranscript('check my tasks'), true);

  assert.equal(
    shouldRestartListeningAfterSpeech({ handsFreeMode: true, sessionStopped: false }),
    true
  );
  assert.equal(
    shouldRestartListeningAfterSpeech({ handsFreeMode: true, sessionStopped: true }),
    false
  );
  assert.equal(
    shouldRestartListeningAfterSpeech({ handsFreeMode: false, sessionStopped: false }),
    false
  );
});

test('Voice style defaults, clamping, inter-sentence pauses, and preview text support Friendly (default), Tyler, and Default', () => {
  assert.equal(normalizeVoiceStyle('friendly'), 'friendly');
  assert.equal(normalizeVoiceStyle('professional'), 'professional');
  assert.equal(normalizeVoiceStyle('tyler'), 'tyler');
  assert.equal(normalizeVoiceStyle('default'), 'default');
  assert.equal(normalizeVoiceStyle('unknown'), 'friendly');
  assert.equal(normalizeVoiceStyle(undefined), 'friendly');

  const friendlyDefaults = getVoiceStyleDefaults('friendly');
  assert.equal(friendlyDefaults.voiceStyle, 'friendly');
  assert.equal(friendlyDefaults.speechPitch, 1.0);
  assert.equal(friendlyDefaults.speechRate, 1.0);
  assert.equal(friendlyDefaults.geminiVoiceName, 'Puck');

  const proDefaults = getVoiceStyleDefaults('professional');
  assert.equal(proDefaults.voiceStyle, 'professional');
  assert.equal(proDefaults.speechPitch, 1.0);
  assert.equal(proDefaults.speechRate, 1.0);
  assert.equal(proDefaults.geminiVoiceName, 'Charon');

  const tylerDefaults = getVoiceStyleDefaults('tyler');
  assert.equal(tylerDefaults.speechPitch, 0.7);
  assert.equal(tylerDefaults.speechRate, 0.9);
  assert.equal(tylerDefaults.geminiVoiceName, 'Fenrir');

  const stdDefaults = getVoiceStyleDefaults('default');
  assert.equal(stdDefaults.speechPitch, 1.0);
  assert.equal(stdDefaults.speechRate, 1.0);
  assert.equal(stdDefaults.geminiVoiceName, 'Charon');

  assert.equal(clampSpeechPitch(0.1), 0.5);
  assert.equal(clampSpeechPitch(2.4), 1.5);
  assert.equal(clampSpeechPitch(0.72), 0.72);
  assert.equal(clampSpeechRate(0.2), 0.7);
  assert.equal(clampSpeechRate(2.0), 1.5);
  assert.equal(clampSpeechRate(0.9), 0.9);

  assert.equal(getInterSentencePauseMs('tyler') > getInterSentencePauseMs('friendly'), true);
  assert.equal(getInterSentencePauseMs('friendly') >= getInterSentencePauseMs('default'), true);

  const enPreview = buildVoicePreviewText('tyler', 'en-IN');
  const hiPreview = buildVoicePreviewText('tyler', 'hi-IN');
  assert.equal(containsDevanagari(enPreview), false);
  assert.equal(containsDevanagari(hiPreview), true);

  const friendlyEn = buildVoicePreviewText('friendly', 'en-IN');
  const friendlyHi = buildVoicePreviewText('friendly', 'hi-IN');
  assert.equal(containsDevanagari(friendlyEn), false);
  assert.equal(containsDevanagari(friendlyHi), true);
  assert.equal(friendlyEn.toLowerCase().includes('bhai'), true);
  assert.equal(friendlyHi.includes('भाई'), true);

  const proEn = buildVoicePreviewText('professional', 'en-IN');
  const proHi = buildVoicePreviewText('professional', 'hi-IN');
  assert.equal(containsDevanagari(proEn), false);
  assert.equal(containsDevanagari(proHi), true);
  assert.equal(proEn.toLowerCase().includes('bhai'), false);

  const sentences = splitSpeechSentences('First line. Second line! तीसरा वाक्य।', 180);
  assert.deepEqual(sentences, ['First line.', 'Second line!', 'तीसरा वाक्य।']);
});

test('Tyler mode picks deepest male hi-IN and English voices and flags missing male Hindi voice cleanly', () => {
  const mixedVoices = [
    { name: 'Microsoft Swara Online (Natural)', lang: 'hi-IN', voiceURI: 'hi-in-x-hia' },
    { name: 'Google Hindi Male (Madhav)', lang: 'hi-IN', voiceURI: 'hi-in-x-hid', localService: true },
    { name: 'Samantha', lang: 'en-US', voiceURI: 'samantha' },
    { name: 'Google English India Male', lang: 'en-IN', voiceURI: 'en-in-x-end', localService: true },
  ];

  assert.equal(hasMaleHindiVoice(mixedVoices), true);

  const hiPick = pickSpeechSynthesisVoice(mixedVoices, 'hi-IN', '', 'tyler');
  assert.equal(hiPick.reason, 'ok');
  assert.equal(hiPick.voice?.voiceURI, 'hi-in-x-hid');
  assert.equal(hiPick.missingMaleHindiVoice, false);

  const enPick = pickSpeechSynthesisVoice(mixedVoices, 'en-IN', '', 'tyler');
  assert.equal(enPick.reason, 'ok');
  assert.equal(enPick.voice?.voiceURI, 'en-in-x-end');

  // When only female/unlabeled Hindi voices exist, warn clearly and fall back to best hi-IN voice
  const femaleOnlyHindi = [
    { name: 'Google हिन्दी Female', lang: 'hi-IN', voiceURI: 'hi-in-x-hia' },
    { name: 'Daniel', lang: 'en-GB', voiceURI: 'daniel' },
  ];
  assert.equal(hasMaleHindiVoice(femaleOnlyHindi), false);
  const fallbackHi = pickSpeechSynthesisVoice(femaleOnlyHindi, 'hi-IN', '', 'tyler');
  assert.equal(fallbackHi.reason, 'ok');
  assert.equal(fallbackHi.voice?.voiceURI, 'hi-in-x-hia');
  assert.equal(fallbackHi.missingMaleHindiVoice, true);
  assert.equal(MISSING_MALE_HINDI_VOICE_MESSAGE.includes('Text-to-speech settings'), true);
});

test('buildVoiceStylePersonaInstruction applies concise (<80 words) Tyler tone only to conversational replies', () => {
  assert.equal(buildVoiceStylePersonaInstruction('default'), '');
  const tylerPrompt = buildVoiceStylePersonaInstruction('tyler');
  const wordCount = tylerPrompt.trim().split(/\s+/).length;
  assert.equal(wordCount < 80, true, `Expected Tyler persona under 80 words, got ${wordCount}`);
  assert.equal(tylerPrompt.includes('100% original wording'), true);
  assert.equal(tylerPrompt.includes('Devanagari'), true);
  assert.equal(tylerPrompt.includes('tool summaries, task lists, verification labels, errors'), true);
});

test('extractCompleteSpeechSentences emits complete English and Hindi sentences incrementally during streaming', () => {
  const step1 = extractCompleteSpeechSentences('Systems online. No drama');
  assert.deepEqual(step1.sentences, ['Systems online.']);
  assert.equal(step1.remainder.trim(), 'No drama');

  const step2 = extractCompleteSpeechSentences(step1.remainder + ', no filler! सब ठीक है। अगला');
  assert.deepEqual(step2.sentences, ['No drama, no filler!', 'सब ठीक है।']);
  assert.equal(step2.remainder.trim(), 'अगला');

  // Does not prematurely split mid-token when punctuation is at the very end without trailing space
  const step3 = extractCompleteSpeechSentences('Version 2.');
  assert.deepEqual(step3.sentences, []);
  assert.equal(step3.remainder, 'Version 2.');
});

test('DEFAULT_VOICE_SETTINGS provides clean Friendly default reset values', () => {
  assert.equal(DEFAULT_VOICE_SETTINGS.voiceStyle, 'friendly');
  assert.equal(DEFAULT_VOICE_SETTINGS.voiceStyleUserSelected, false);
  assert.equal(DEFAULT_VOICE_SETTINGS.voiceName, 'Puck');
  assert.equal(DEFAULT_VOICE_SETTINGS.speechRate, 1.0);
  assert.equal(DEFAULT_VOICE_SETTINGS.speechPitch, 1.0);
  assert.equal(DEFAULT_VOICE_SETTINGS.autoSendVoice, true);
  assert.equal(DEFAULT_VOICE_SETTINGS.handsFreeMode, false);
  assert.equal(DEFAULT_VOICE_SETTINGS.ttsEnabled, false);
  assert.equal(DEFAULT_VOICE_SETTINGS.browserVoiceName, '');
  assert.equal(DEFAULT_VOICE_SETTINGS.browserVoiceLang, '');
});

test('Friendly persona uses close-friend Hinglish tone, honesty, safe stress support, clean code/PDF rules, and IST time periods', () => {
  const morningUtc = new Date('2026-12-13T03:00:00.000Z'); // 08:30 IST
  const afternoonUtc = new Date('2026-12-13T08:00:00.000Z'); // 13:30 IST
  const eveningUtc = new Date('2026-12-13T13:00:00.000Z'); // 18:30 IST
  const nightUtc = new Date('2026-12-13T18:30:00.000Z'); // 00:00 IST

  assert.equal(getIstTimePeriod(morningUtc).period, 'morning');
  assert.equal(getIstTimePeriod(afternoonUtc).period, 'afternoon');
  assert.equal(getIstTimePeriod(eveningUtc).period, 'evening');
  assert.equal(getIstTimePeriod(nightUtc).period, 'late_night');

  for (const dt of [morningUtc, afternoonUtc, eveningUtc, nightUtc]) {
    const prompt = buildVoiceStylePersonaInstruction('friendly', dt);
    const words = prompt.trim().split(/\s+/).length;
    assert.equal(words < 140, true, `Expected Friendly persona under 140 words, got ${words}`);
    assert.equal(prompt.includes('desi dost'), true);
    assert.equal(prompt.includes('bhai'), true);
    assert.equal(prompt.includes('Hinglish'), true);
    assert.equal(prompt.includes('Devanagari'), true);
    assert.equal(prompt.includes('no fake body or feelings'), true);
    assert.equal(prompt.includes('do not repeat them every reply'), true);
    assert.equal(prompt.includes('no flattery or made-up facts'), true);
    assert.equal(prompt.includes('risky plans'), true);
    assert.equal(prompt.includes('supportive and serious first'), true);
    assert.equal(prompt.includes('dark jokes only for everyday stress'), true);
    assert.equal(prompt.includes('never about self-harm'), true);
    assert.equal(prompt.includes('Code, documents, PDFs'), true);
    assert.equal(prompt.includes('professional'), true);
    assert.equal(prompt.includes('1-3 short sentences'), true);
    assert.equal(prompt.includes('max 1 question'), true);
    assert.equal(prompt.includes('clear and neutral'), true);
  }

  const nightPrompt = buildVoiceStylePersonaInstruction('friendly', nightUtc);
  assert.equal(nightPrompt.toLowerCase().includes('rest'), true);
  assert.equal(buildVoiceStylePersonaInstruction(undefined, morningUtc).includes('Friendly Preset'), true);
});

test('Professional persona is formal, concise, free of slang/jokes, and keeps code/docs/PDFs structured', () => {
  const proPrompt = buildVoiceStylePersonaInstruction('professional');
  const words = proPrompt.trim().split(/\s+/).length;
  assert.equal(words < 60, true, `Expected Professional persona under 60 words, got ${words}`);
  assert.equal(proPrompt.includes('Professional Preset'), true);
  assert.equal(proPrompt.includes('no slang'), true);
  assert.equal(proPrompt.includes('no jokes'), true);
  assert.equal(proPrompt.includes('code, documents, PDFs'), true);
  assert.equal(proPrompt.includes('Friendly Preset'), false);
  assert.equal(proPrompt.includes('Tyler Preset'), false);
});

test('filterHindiAndEnglishVoices lists all available hi-IN and English voices and excludes other languages', () => {
  const voices = [
    { name: 'French Voice', lang: 'fr-FR', voiceURI: 'fr-fr' },
    { name: 'Samantha', lang: 'en-US', voiceURI: 'samantha' },
    { name: 'Google हिन्दी Female', lang: 'hi-IN', voiceURI: 'hi-in-x-hia' },
    { name: 'Google Hindi Male (Madhav)', lang: 'hi-IN', voiceURI: 'hi-in-x-hid', localService: true },
    { name: 'Google English India Male', lang: 'en-IN', voiceURI: 'en-in-x-end', localService: true },
    { name: 'Spanish Voice', lang: 'es-ES', voiceURI: 'es-es' },
  ];

  const listed = filterHindiAndEnglishVoices(voices);
  assert.equal(listed.length, 4);
  assert.equal(listed.some((v) => v.lang === 'fr-FR' || v.lang === 'es-ES'), false);
  // Hindi voices grouped first, with male voice ahead of female voice
  assert.equal(listed[0].name, 'Google Hindi Male (Madhav)');
  assert.equal(listed[1].name, 'Google हिन्दी Female');
  // English voices next, with deeper male en-IN ahead of female en-US
  assert.equal(listed[2].name, 'Google English India Male');
  assert.equal(listed[3].name, 'Samantha');
});

test('saved voice name always overrides automatic and Tyler voice selection', () => {
  const voices = [
    { name: 'Google हिन्दी Female', lang: 'hi-IN', voiceURI: 'hi-in-x-hia' },
    { name: 'Google Hindi Male (Madhav)', lang: 'hi-IN', voiceURI: 'hi-in-x-hid', localService: true },
    { name: 'Daniel', lang: 'en-GB', voiceURI: 'daniel' },
    { name: 'Google English India Male', lang: 'en-IN', voiceURI: 'en-in-x-end', localService: true },
  ];

  // Exact saved voice name beats first available voice in default mode
  const manualDefault = pickSpeechSynthesisVoice(voices, 'hi-IN', '', 'default', {
    savedVoiceName: 'Google Hindi Male (Madhav)',
    savedVoiceLang: 'hi-IN',
  });
  assert.equal(manualDefault.reason, 'ok');
  assert.equal(manualDefault.voice?.name, 'Google Hindi Male (Madhav)');
  assert.equal(manualDefault.usedManualOverride, true);
  assert.equal(manualDefault.missingSavedVoice, false);

  // Manual choice ALWAYS overrides Tyler preset (even if Tyler would pick a different voice)
  const manualOverTyler = pickSpeechSynthesisVoice(voices, 'en-IN', '', 'tyler', {
    savedVoiceName: 'Daniel',
    savedVoiceLang: 'en-GB',
  });
  assert.equal(manualOverTyler.reason, 'ok');
  assert.equal(manualOverTyler.voice?.name, 'Daniel');
  assert.equal(manualOverTyler.usedManualOverride, true);
  assert.equal(manualOverTyler.missingSavedVoice, false);

  // Without manual override, Tyler still defaults to deepest male voice available
  const tylerAuto = pickSpeechSynthesisVoice(voices, 'en-IN', '', 'tyler');
  assert.equal(tylerAuto.reason, 'ok');
  assert.equal(tylerAuto.voice?.name, 'Google English India Male');
});

test('missing saved voice shows notice and falls back to another voice of the same language', () => {
  const voices = [
    { name: 'Google हिन्दी Female', lang: 'hi-IN', voiceURI: 'hi-in-x-hia' },
    { name: 'Google Hindi Male (Madhav)', lang: 'hi-IN', voiceURI: 'hi-in-x-hid', localService: true },
    { name: 'Samantha', lang: 'en-US', voiceURI: 'samantha' },
    { name: 'Google English India Male', lang: 'en-IN', voiceURI: 'en-in-x-end', localService: true },
  ];

  const missingHindi = pickSpeechSynthesisVoice(voices, 'en-IN', '', 'tyler', {
    savedVoiceName: 'Removed Hindi Voice',
    savedVoiceLang: 'hi-IN',
  });
  assert.equal(missingHindi.reason, 'ok');
  assert.equal(missingHindi.missingSavedVoice, true);
  // Falls back to same language (hi-IN) and picks deepest male hi-IN for Tyler
  assert.equal(missingHindi.voice?.name, 'Google Hindi Male (Madhav)');
  assert.equal(missingHindi.voice?.lang, 'hi-IN');
  assert.equal(
    missingHindi.missingSavedVoiceNotice?.includes('Removed Hindi Voice'),
    true
  );
  assert.equal(
    missingHindi.missingSavedVoiceNotice?.includes('Google Hindi Male (Madhav)'),
    true
  );

  const missingEnglish = pickSpeechSynthesisVoice(voices, 'hi-IN', '', 'default', {
    savedVoiceName: 'Removed English Voice',
    savedVoiceLang: 'en-IN',
  });
  assert.equal(missingEnglish.reason, 'ok');
  assert.equal(missingEnglish.missingSavedVoice, true);
  assert.equal(missingEnglish.voice?.lang.startsWith('en'), true);
  assert.equal(
    formatMissingSavedVoiceNotice('Removed English Voice', 'Google English India Male', 'en-IN').includes(
      'Removed English Voice'
    ),
    true
  );
});

test('silence wait time clamps strictly to 2-8 seconds with default 3 seconds', () => {
  assert.equal(DEFAULT_VOICE_SETTINGS.silenceWaitSec, 3);
  assert.equal(clampVoiceSilenceWaitSec(undefined), 3);
  assert.equal(clampVoiceSilenceWaitSec('bad'), 3);
  assert.equal(clampVoiceSilenceWaitSec(0), 2);
  assert.equal(clampVoiceSilenceWaitSec(1), 2);
  assert.equal(clampVoiceSilenceWaitSec(2), 2);
  assert.equal(clampVoiceSilenceWaitSec(3.4), 3);
  assert.equal(clampVoiceSilenceWaitSec(5.6), 6);
  assert.equal(clampVoiceSilenceWaitSec(8), 8);
  assert.equal(clampVoiceSilenceWaitSec(12), 8);

  assert.equal(getVoiceSilenceTimeoutMs(undefined), 3000);
  assert.equal(getVoiceSilenceTimeoutMs(2), 2000);
  assert.equal(getVoiceSilenceTimeoutMs(5), 5000);
  assert.equal(getVoiceSilenceTimeoutMs(20), 8000);
});

test('mergeSpeechTranscriptSegments appends new speech and prevents duplicates across restarts', () => {
  assert.equal(
    mergeSpeechTranscriptSegments('hello bhai', 'kya haal hai'),
    'hello bhai kya haal hai'
  );
  assert.equal(mergeSpeechTranscriptSegments('', 'first part'), 'first part');
  assert.equal(mergeSpeechTranscriptSegments('first part', ''), 'first part');
  assert.equal(
    mergeSpeechTranscriptSegments('hello bhai', 'Hello bhai.'),
    'hello bhai'
  );
  assert.equal(
    mergeSpeechTranscriptSegments('jarvis open library', 'open library'),
    'jarvis open library'
  );
  assert.equal(
    mergeSpeechTranscriptSegments('hello bhai', 'hello bhai aaj kya padhna hai'),
    'hello bhai aaj kya padhna hai'
  );
  assert.equal(
    mergeSpeechTranscriptSegments('mujhe aaj subah', 'aaj subah exam ki taiyari karni hai'),
    'mujhe aaj subah exam ki taiyari karni hai'
  );
  assert.equal(
    mergeSpeechTranscriptSegments('आज मुझे पढ़ाई', 'पढ़ाई करनी है'),
    'आज मुझे पढ़ाई करनी है'
  );
  assert.equal(
    mergeSpeechTranscriptSegments('नमस्ते भाई', 'कैसे हो'),
    'नमस्ते भाई कैसे हो'
  );
});

test('shouldSilentlyRestartRecognition keeps listening on early stops and halts safely on stop/send/errors/limits', () => {
  const base = {
    sessionStopped: false,
    suppressRestart: false,
    finishedBySilence: false,
    manualSendRequested: false,
    fallbackTriggered: false,
    hasTranscript: true,
    silenceTimerActive: true,
    restartCount: 0,
    elapsedSinceActivityMs: 1200,
  };

  assert.equal(shouldSilentlyRestartRecognition(base), true);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, errorCode: 'no-speech' }), true);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, errorCode: 'aborted' }), true);
  assert.equal(
    shouldSilentlyRestartRecognition({
      ...base,
      hasTranscript: false,
      silenceTimerActive: false,
      elapsedSinceActivityMs: 5000,
    }),
    true
  );

  assert.equal(shouldSilentlyRestartRecognition({ ...base, sessionStopped: true }), false);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, suppressRestart: true }), false);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, finishedBySilence: true }), false);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, manualSendRequested: true }), false);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, fallbackTriggered: true }), false);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, errorCode: 'not-allowed' }), false);
  assert.equal(shouldSilentlyRestartRecognition({ ...base, errorCode: 'network' }), false);
  assert.equal(
    shouldSilentlyRestartRecognition({ ...base, restartCount: MAX_RECOGNITION_SILENT_RESTARTS }),
    false
  );
  assert.equal(
    shouldSilentlyRestartRecognition({
      ...base,
      hasTranscript: false,
      silenceTimerActive: false,
      elapsedSinceActivityMs: MAX_IDLE_MIC_LISTEN_MS + 1,
    }),
    false
  );
});



