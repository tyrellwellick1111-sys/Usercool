import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceLanguage, VoiceSettings, VoiceStyle } from '../shared/types';
import {
  buildVoicePreviewText,
  clampSpeechPitch,
  clampSpeechRate,
  clampVoiceSilenceWaitSec,
  classifyMicrophoneError,
  extractCompleteSpeechSentences,
  formatNoVoiceError,
  getInterSentencePauseMs,
  getVoiceSilenceTimeoutMs,
  isHindiVoice,
  isValidVoiceTranscript,
  mergeSpeechTranscriptSegments,
  MISSING_MALE_HINDI_VOICE_MESSAGE,
  normalizeVoiceStyle,
  pickSpeechSynthesisVoice,
  pickSupportedRecorderMimeType,
  resolveSpeechRecognitionLang,
  resolveTtsUtteranceLang,
  sanitizeTextForSpeech,
  shouldRestartListeningAfterSpeech,
  shouldSilentlyRestartRecognition,
  splitSpeechSentences,
  VOICE_CANCEL_WINDOW_MS,
  VOICE_SILENCE_WAIT_DEFAULT_SEC,
  type VoiceEngineState,
} from '../shared/voiceUtils';

export type VoiceStatus = VoiceEngineState;
export type MicPermissionState =
  | 'unknown'
  | 'prompt'
  | 'granted'
  | 'denied'
  | 'unsupported';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function useVoiceEngine(options: {
  voiceSettings: VoiceSettings;
  onTranscriptReady: (text: string, autoSubmit: boolean) => void;
  onPendingSendCancelled?: (text: string) => void;
  fetchWithAuth?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}) {
  const {
    voiceSettings,
    onTranscriptReady,
    onPendingSendCancelled,
    fetchWithAuth,
  } = options;
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [interimText, setInterimText] = useState('');
  const [pendingVoiceSend, setPendingVoiceSend] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceWarning, setVoiceWarning] = useState<string | null>(null);
  const [micPermission, setMicPermission] = useState<MicPermissionState>('unknown');
  const [ttsFallbackActive, setTtsFallbackActive] = useState(false);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [listeningElapsedSec, setListeningElapsedSec] = useState(0);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const recognitionSessionIdRef = useRef(0);
  const recognitionRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionCommittedTranscriptRef = useRef('');
  const sessionLatestTranscriptRef = useRef('');
  const sessionLastActivityMsRef = useRef(0);
  const silentRestartCountRef = useRef(0);
  const finishedBySilenceRef = useRef(false);
  const manualSendRequestedRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsKeepAliveRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sentencePauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handsFreeRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSendTextRef = useRef<string | null>(null);
  const voiceSessionStoppedRef = useRef(false);
  const speakRequestIdRef = useRef(0);
  const suppressRecognitionRestartRef = useRef(false);
  const streamingSpeechRef = useRef<{
    requestId: number;
    buffer: string;
    queue: string[];
    speaking: boolean;
    finished: boolean;
    started: boolean;
    restartHandsFree: boolean;
    onSpeechStart?: () => void;
    voices: SpeechSynthesisVoice[];
  } | null>(null);

  const speechCallbackRef = useRef(onTranscriptReady);
  speechCallbackRef.current = onTranscriptReady;
  const cancelCallbackRef = useRef(onPendingSendCancelled);
  cancelCallbackRef.current = onPendingSendCancelled;
  const authFetchRef = useRef(fetchWithAuth ?? fetch);
  authFetchRef.current = fetchWithAuth ?? fetch;

  const autoSendRef = useRef(voiceSettings.autoSendVoice);
  autoSendRef.current = voiceSettings.autoSendVoice;

  const silenceWaitSecRef = useRef<number>(
    clampVoiceSilenceWaitSec(
      voiceSettings.silenceWaitSec,
      VOICE_SILENCE_WAIT_DEFAULT_SEC
    )
  );
  silenceWaitSecRef.current = clampVoiceSilenceWaitSec(
    voiceSettings.silenceWaitSec,
    VOICE_SILENCE_WAIT_DEFAULT_SEC
  );

  const handsFreeRef = useRef(voiceSettings.handsFreeMode);
  handsFreeRef.current = voiceSettings.handsFreeMode;

  const langPrefRef = useRef<VoiceLanguage>(
    voiceSettings.recognitionLang ?? 'bilingual'
  );
  langPrefRef.current = voiceSettings.recognitionLang ?? 'bilingual';

  const voiceStyleRef = useRef<VoiceStyle>(
    normalizeVoiceStyle(voiceSettings.voiceStyle)
  );
  voiceStyleRef.current = normalizeVoiceStyle(voiceSettings.voiceStyle);

  const speechRateRef = useRef<number>(
    clampSpeechRate(
      voiceSettings.speechRate,
      voiceStyleRef.current === 'tyler' ? 0.9 : 1.0
    )
  );
  speechRateRef.current = clampSpeechRate(
    voiceSettings.speechRate,
    voiceStyleRef.current === 'tyler' ? 0.9 : 1.0
  );

  const speechPitchRef = useRef<number>(
    clampSpeechPitch(
      voiceSettings.speechPitch,
      voiceStyleRef.current === 'tyler' ? 0.7 : 1.0
    )
  );
  speechPitchRef.current = clampSpeechPitch(
    voiceSettings.speechPitch,
    voiceStyleRef.current === 'tyler' ? 0.7 : 1.0
  );

  const browserVoiceNameRef = useRef<string>(voiceSettings.browserVoiceName ?? '');
  browserVoiceNameRef.current = voiceSettings.browserVoiceName ?? '';

  const browserVoiceLangRef = useRef<string>(voiceSettings.browserVoiceLang ?? '');
  browserVoiceLangRef.current = voiceSettings.browserVoiceLang ?? '';

  const browserVoiceURIRef = useRef<string>(voiceSettings.browserVoiceURI ?? '');
  browserVoiceURIRef.current = voiceSettings.browserVoiceURI ?? '';

  const startLiveDictationRef = useRef<() => Promise<void>>(async () => {});

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const recorderSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  // Probe microphone permission status without prompting on load
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    if (!navigator.mediaDevices?.getUserMedia && !getSpeechRecognitionCtor()) {
      setMicPermission('unsupported');
      return;
    }
    const perms = navigator.permissions;
    if (!perms?.query) return;

    let mounted = true;
    let statusObj: PermissionStatus | null = null;
    perms
      .query({ name: 'microphone' as PermissionName })
      .then((res) => {
        if (!mounted) return;
        statusObj = res;
        if (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt') {
          setMicPermission(res.state);
        }
        res.onchange = () => {
          if (!mounted) return;
          if (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt') {
            setMicPermission(res.state);
          }
        };
      })
      .catch(() => {
        // Safari/some WebViews don't support querying 'microphone'
      });

    return () => {
      mounted = false;
      if (statusObj) statusObj.onchange = null;
    };
  }, []);

  // Load and track available Web Speech API voices for settings and playback
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    const synth = window.speechSynthesis;
    const syncVoices = () => {
      try {
        const list = synth.getVoices();
        if (Array.isArray(list)) {
          setAvailableVoices(list);
        }
      } catch {
        // Ignore browser voice enumeration errors
      }
    };
    syncVoices();
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', syncVoices);
      return () => synth.removeEventListener('voiceschanged', syncVoices);
    }
    const prevHandler = synth.onvoiceschanged;
    synth.onvoiceschanged = syncVoices;
    return () => {
      if (synth.onvoiceschanged === syncVoices) {
        synth.onvoiceschanged = prevHandler ?? null;
      }
    };
  }, []);

  const stopMetering = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const startMicMetering = useCallback(async (stream: MediaStream) => {
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      let lastEmitMs = 0;
      let lastLevel = -1;
      const tick = () => {
        const now = performance.now();
        if (now - lastEmitMs >= 100) {
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            sum += data[i];
          }
          const avg = sum / Math.max(1, data.length);
          const next = Math.min(1, avg / 96);
          if (Math.abs(next - lastLevel) >= 0.04) {
            lastLevel = next;
            setAudioLevel(next);
          }
          lastEmitMs = now;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // Metering is visual enhancement only
    }
  }, []);

  const ensureMicrophoneAccess = useCallback(
    async (keepStreamForRecorder: boolean): Promise<{
      ok: boolean;
      stream: MediaStream | null;
    }> => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        if (!keepStreamForRecorder && getSpeechRecognitionCtor()) {
          return { ok: true, stream: null };
        }
        setMicPermission('unsupported');
        setVoiceError(
          'Microphone capture is unavailable in this browser. Open Project Jarvis in Chrome over HTTPS.'
        );
        setStatus('error');
        return { ok: false, stream: null };
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setMicPermission('granted');
        if (!keepStreamForRecorder) {
          // IMPORTANT for Samsung Galaxy Tab S9 Android Chrome:
          // Release getUserMedia tracks immediately before starting SpeechRecognition
          // so Android's audio focus doesn't collide with Web Speech API.
          stream.getTracks().forEach((t) => t.stop());
          return { ok: true, stream: null };
        }
        return { ok: true, stream };
      } catch (err) {
        const classified = classifyMicrophoneError(err);
        if (classified.denied) {
          setMicPermission('denied');
        }
        setVoiceError(classified.message);
        setStatus('error');
        return { ok: false, stream: null };
      }
    },
    []
  );

  const clearTtsKeepAlive = useCallback(() => {
    if (ttsKeepAliveRef.current !== null) {
      clearInterval(ttsKeepAliveRef.current);
      ttsKeepAliveRef.current = null;
    }
  }, []);

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const clearRecognitionRestartTimer = useCallback(() => {
    if (recognitionRestartTimerRef.current !== null) {
      clearTimeout(recognitionRestartTimerRef.current);
      recognitionRestartTimerRef.current = null;
    }
  }, []);

  const clearPendingSendTimer = useCallback(() => {
    if (pendingSendTimerRef.current !== null) {
      clearTimeout(pendingSendTimerRef.current);
      pendingSendTimerRef.current = null;
    }
    pendingSendTextRef.current = null;
    setPendingVoiceSend(null);
  }, []);

  const clearSentencePauseTimer = useCallback(() => {
    if (sentencePauseTimerRef.current !== null) {
      clearTimeout(sentencePauseTimerRef.current);
      sentencePauseTimerRef.current = null;
    }
  }, []);

  const clearHandsFreeRestartTimer = useCallback(() => {
    if (handsFreeRestartTimerRef.current !== null) {
      clearTimeout(handsFreeRestartTimerRef.current);
      handsFreeRestartTimerRef.current = null;
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speakRequestIdRef.current += 1;
    streamingSpeechRef.current = null;
    clearTtsKeepAlive();
    clearSentencePauseTimer();
    clearHandsFreeRestartTimer();
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (activeAudioRef.current) {
      activeAudioRef.current.onended = null;
      activeAudioRef.current.onerror = null;
      activeAudioRef.current.pause();
      activeAudioRef.current.src = '';
      activeAudioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setTtsFallbackActive(false);
    setStatus((prev) => (prev === 'speaking' ? 'idle' : prev));
  }, [clearHandsFreeRestartTimer, clearSentencePauseTimer, clearTtsKeepAlive]);

  const waitForSpeechVoices = useCallback(
    async (synth: SpeechSynthesis, requestId: number): Promise<SpeechSynthesisVoice[]> => {
      const immediate = synth.getVoices?.() ?? [];
      if (immediate.length > 0 || requestId !== speakRequestIdRef.current) {
        return immediate;
      }
      return await new Promise<SpeechSynthesisVoice[]>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (typeof synth.removeEventListener === 'function') {
            synth.removeEventListener('voiceschanged', onVoices);
          }
          const latest = synth.getVoices?.() ?? [];
          if (latest.length > 0) {
            setAvailableVoices(latest);
          }
          resolve(latest);
        };
        const onVoices = () => finish();
        const timer = setTimeout(finish, 350);
        if (typeof synth.addEventListener === 'function') {
          synth.addEventListener('voiceschanged', onVoices);
        } else {
          finish();
        }
      });
    },
    []
  );

  const speakWithBrowser = useCallback(
    async (
      text: string,
      rate: number,
      pitch: number,
      langPref: VoiceLanguage,
      voiceStyle: VoiceStyle,
      requestId: number,
      fallbackNotice = false
    ) => {
      if (requestId !== speakRequestIdRef.current) {
        return;
      }
      if (
        typeof window === 'undefined' ||
        !('speechSynthesis' in window) ||
        typeof SpeechSynthesisUtterance === 'undefined'
      ) {
        setVoiceError(formatNoVoiceError('unsupported', 'en-IN'));
        setStatus('error');
        return;
      }

      const cleaned = sanitizeTextForSpeech(text);
      if (!cleaned) {
        setStatus('idle');
        return;
      }

      const synth = window.speechSynthesis;
      synth.cancel();

      const voices = await waitForSpeechVoices(synth, requestId);
      if (requestId !== speakRequestIdRef.current) {
        return;
      }

      const primaryLang = resolveTtsUtteranceLang(cleaned, langPref);
      const primarySelection = pickSpeechSynthesisVoice(
        voices,
        primaryLang,
        browserVoiceURIRef.current,
        voiceStyle,
        {
          savedVoiceName: browserVoiceNameRef.current,
          savedVoiceLang: browserVoiceLangRef.current,
        }
      );

      if (!primarySelection.voice) {
        setTtsFallbackActive(false);
        setVoiceError(
          primarySelection.missingSavedVoiceNotice ||
            formatNoVoiceError(primarySelection.reason, primaryLang)
        );
        setStatus('error');
        return;
      }

      if (primarySelection.missingSavedVoiceNotice) {
        setVoiceWarning(primarySelection.missingSavedVoiceNotice);
      } else if (primarySelection.missingMaleHindiVoice) {
        setVoiceWarning(MISSING_MALE_HINDI_VOICE_MESSAGE);
      }

      const sentences = splitSpeechSentences(cleaned, 180);
      if (sentences.length === 0) {
        setStatus('idle');
        return;
      }

      const pauseMs = getInterSentencePauseMs(voiceStyle);
      setTtsFallbackActive(fallbackNotice);
      setStatus('speaking');

      clearTtsKeepAlive();
      ttsKeepAliveRef.current = setInterval(() => {
        if (requestId !== speakRequestIdRef.current) {
          clearTtsKeepAlive();
          return;
        }
        try {
          if (synth.speaking && synth.paused) {
            synth.resume();
          }
        } catch {
          // Keep-alive optional
        }
      }, 4000);

      const speakSentenceAt = (index: number) => {
        if (requestId !== speakRequestIdRef.current) {
          clearTtsKeepAlive();
          return;
        }
        const sentenceText = sentences[index];
        const sentenceLang = resolveTtsUtteranceLang(sentenceText, langPref);
        const sentencePick = pickSpeechSynthesisVoice(
          voices,
          sentenceLang,
          browserVoiceURIRef.current,
          voiceStyle,
          {
            savedVoiceName: browserVoiceNameRef.current,
            savedVoiceLang: browserVoiceLangRef.current,
          }
        );
        if (sentencePick.missingSavedVoiceNotice) {
          setVoiceWarning(sentencePick.missingSavedVoiceNotice);
        } else if (sentencePick.missingMaleHindiVoice) {
          setVoiceWarning(MISSING_MALE_HINDI_VOICE_MESSAGE);
        }
        const selectedVoice = sentencePick.voice ?? primarySelection.voice;
        const utterance = new SpeechSynthesisUtterance(sentenceText);
        utterance.lang = selectedVoice?.lang || sentenceLang;
        utterance.rate = rate;
        utterance.pitch = pitch;
        if (selectedVoice) {
          try {
            utterance.voice = selectedVoice;
          } catch {
            // Fallback to lang-based synthesis if browser rejects voice object
          }
        }

        utterance.onend = () => {
          if (requestId !== speakRequestIdRef.current) return;
          if (index + 1 < sentences.length) {
            clearSentencePauseTimer();
            sentencePauseTimerRef.current = setTimeout(() => {
              sentencePauseTimerRef.current = null;
              speakSentenceAt(index + 1);
            }, pauseMs);
            return;
          }
          clearTtsKeepAlive();
          setTtsFallbackActive(false);
          setStatus('idle');
          if (
            shouldRestartListeningAfterSpeech({
              handsFreeMode: handsFreeRef.current,
              sessionStopped: voiceSessionStoppedRef.current,
            })
          ) {
            clearHandsFreeRestartTimer();
            handsFreeRestartTimerRef.current = setTimeout(() => {
              handsFreeRestartTimerRef.current = null;
              if (
                shouldRestartListeningAfterSpeech({
                  handsFreeMode: handsFreeRef.current,
                  sessionStopped: voiceSessionStoppedRef.current,
                })
              ) {
                void startLiveDictationRef.current();
              }
            }, 250);
          }
        };

        utterance.onerror = (evt) => {
          if (requestId !== speakRequestIdRef.current) return;
          clearTtsKeepAlive();
          clearSentencePauseTimer();
          const errCode = (evt as { error?: string }).error || '';
          setTtsFallbackActive(false);
          if (errCode === 'canceled' || errCode === 'interrupted') {
            setStatus('idle');
            return;
          }
          if (errCode === 'voice-unavailable' || errCode === 'language-unavailable') {
            setVoiceError(formatNoVoiceError('missing-lang-voice', sentenceLang));
          } else {
            setVoiceError(
              'Browser voice playback failed. Check media volume and Chrome TTS voice settings on your device, then try again.'
            );
          }
          setStatus('error');
        };

        try {
          synth.resume?.();
        } catch {
          // Optional resume before speaking
        }
        synth.speak(utterance);
      };

      speakSentenceAt(0);
    },
    [
      clearHandsFreeRestartTimer,
      clearSentencePauseTimer,
      clearTtsKeepAlive,
      waitForSpeechVoices,
    ]
  );

  const stopListening = useCallback(() => {
    recognitionSessionIdRef.current += 1;
    manualSendRequestedRef.current = false;
    finishedBySilenceRef.current = false;
    suppressRecognitionRestartRef.current = true;
    clearSilenceTimer();
    clearRecognitionRestartTimer();
    sessionCommittedTranscriptRef.current = '';
    sessionLatestTranscriptRef.current = '';
    silentRestartCountRef.current = 0;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors if already stopped
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      voiceSessionStoppedRef.current = true;
      mediaRecorderRef.current.stop();
    }
    stopMetering();
    setInterimText('');
    setStatus((prev) =>
      prev === 'listening' || prev === 'recording' ? 'idle' : prev
    );
  }, [clearRecognitionRestartTimer, clearSilenceTimer, stopMetering]);

  const stopListeningAndSend = useCallback(() => {
    clearSilenceTimer();
    clearRecognitionRestartTimer();
    voiceSessionStoppedRef.current = false;
    suppressRecognitionRestartRef.current = false;
    manualSendRequestedRef.current = true;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Fall through to finalize if recognition already ended
        const textToSend = (
          sessionLatestTranscriptRef.current || sessionCommittedTranscriptRef.current
        ).trim();
        recognitionRef.current = null;
        manualSendRequestedRef.current = false;
        sessionCommittedTranscriptRef.current = '';
        sessionLatestTranscriptRef.current = '';
        stopMetering();
        setInterimText('');
        if (textToSend) {
          speechCallbackRef.current(textToSend, true);
        }
        setStatus('idle');
      }
      return;
    }
    // If Android Chrome was between silent restarts, finalize buffered text immediately
    const buffered = (
      sessionLatestTranscriptRef.current || sessionCommittedTranscriptRef.current
    ).trim();
    if (buffered) {
      recognitionSessionIdRef.current += 1;
      manualSendRequestedRef.current = false;
      finishedBySilenceRef.current = false;
      sessionCommittedTranscriptRef.current = '';
      sessionLatestTranscriptRef.current = '';
      silentRestartCountRef.current = 0;
      stopMetering();
      setInterimText('');
      setStatus('idle');
      speechCallbackRef.current(buffered, true);
      return;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      return;
    }
    manualSendRequestedRef.current = false;
  }, [clearRecognitionRestartTimer, clearSilenceTimer, stopMetering]);

  const speak = useCallback(
    async (
      text: string,
      overrideVoice?: VoiceSettings['voiceName'],
      speakOptions?: { allowWhenSessionStopped?: boolean; restartHandsFree?: boolean }
    ) => {
      if (!text.trim()) return;
      if (voiceSessionStoppedRef.current && !speakOptions?.allowWhenSessionStopped) {
        return;
      }
      if (speakOptions?.restartHandsFree === false) {
        voiceSessionStoppedRef.current = true;
      }

      setVoiceError(null);
      setVoiceWarning(null);
      clearPendingSendTimer();
      stopListening();
      stopSpeaking();

      const requestId = ++speakRequestIdRef.current;
      const langPref = langPrefRef.current;
      const activeStyle = voiceStyleRef.current;
      const activeRate = speechRateRef.current;
      const activePitch = speechPitchRef.current;

      if (voiceSettings.ttsEngine !== 'gemini') {
        await speakWithBrowser(
          text,
          activeRate,
          activePitch,
          langPref,
          activeStyle,
          requestId,
          false
        );
        return;
      }

      const abortController = new AbortController();
      ttsAbortRef.current = abortController;
      setStatus('speaking');

      try {
        const res = await authFetchRef.current('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortController.signal,
          body: JSON.stringify({
            text,
            voiceStyle: activeStyle,
            voiceName:
              overrideVoice ??
              (activeStyle === 'tyler'
                ? 'Fenrir'
                : activeStyle === 'friendly'
                  ? 'Puck'
                  : voiceSettings.voiceName),
          }),
        });

        if (requestId !== speakRequestIdRef.current || abortController.signal.aborted) {
          return;
        }

        if (!res.ok) {
          await speakWithBrowser(
            text,
            activeRate,
            activePitch,
            langPref,
            activeStyle,
            requestId,
            true
          );
          return;
        }

        const data = (await res.json()) as { audioBase64?: string; mimeType?: string };
        if (requestId !== speakRequestIdRef.current || abortController.signal.aborted) {
          return;
        }

        if (!data.audioBase64) {
          await speakWithBrowser(
            text,
            activeRate,
            activePitch,
            langPref,
            activeStyle,
            requestId,
            true
          );
          return;
        }

        const audio = new Audio(
          `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`
        );
        audio.playbackRate = activeRate;
        activeAudioRef.current = audio;

        audio.onended = () => {
          if (requestId !== speakRequestIdRef.current) return;
          activeAudioRef.current = null;
          setTtsFallbackActive(false);
          setStatus('idle');
          if (
            shouldRestartListeningAfterSpeech({
              handsFreeMode: handsFreeRef.current,
              sessionStopped: voiceSessionStoppedRef.current,
            })
          ) {
            clearHandsFreeRestartTimer();
            handsFreeRestartTimerRef.current = setTimeout(() => {
              handsFreeRestartTimerRef.current = null;
              if (
                shouldRestartListeningAfterSpeech({
                  handsFreeMode: handsFreeRef.current,
                  sessionStopped: voiceSessionStoppedRef.current,
                })
              ) {
                void startLiveDictationRef.current();
              }
            }, 250);
          }
        };

        audio.onerror = () => {
          if (requestId !== speakRequestIdRef.current) return;
          activeAudioRef.current = null;
          void speakWithBrowser(
            text,
            activeRate,
            activePitch,
            langPref,
            activeStyle,
            requestId,
            true
          );
        };

        await audio.play();
      } catch (err) {
        if (
          requestId !== speakRequestIdRef.current ||
          (err as { name?: string })?.name === 'AbortError'
        ) {
          return;
        }
        activeAudioRef.current = null;
        await speakWithBrowser(
          text,
          activeRate,
          activePitch,
          langPref,
          activeStyle,
          requestId,
          true
        );
      } finally {
        if (ttsAbortRef.current === abortController) {
          ttsAbortRef.current = null;
        }
      }
    },
    [
      clearHandsFreeRestartTimer,
      clearPendingSendTimer,
      speakWithBrowser,
      stopListening,
      stopSpeaking,
      voiceSettings,
    ]
  );

  const pumpStreamingSpeechQueue = useCallback(() => {
    const session = streamingSpeechRef.current;
    if (!session || session.requestId !== speakRequestIdRef.current) return;
    if (session.speaking) return;

    if (session.queue.length === 0) {
      if (session.finished) {
        streamingSpeechRef.current = null;
        clearTtsKeepAlive();
        setTtsFallbackActive(false);
        setStatus((prev) => (prev === 'speaking' ? 'idle' : prev));
        if (
          session.restartHandsFree &&
          shouldRestartListeningAfterSpeech({
            handsFreeMode: handsFreeRef.current,
            sessionStopped: voiceSessionStoppedRef.current,
          })
        ) {
          clearHandsFreeRestartTimer();
          handsFreeRestartTimerRef.current = setTimeout(() => {
            handsFreeRestartTimerRef.current = null;
            if (
              shouldRestartListeningAfterSpeech({
                handsFreeMode: handsFreeRef.current,
                sessionStopped: voiceSessionStoppedRef.current,
              })
            ) {
              void startLiveDictationRef.current();
            }
          }, 250);
        }
      }
      return;
    }

    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      streamingSpeechRef.current = null;
      setVoiceError(formatNoVoiceError('unsupported', 'en-IN'));
      setStatus('error');
      return;
    }

    const synth = window.speechSynthesis;
    const latestVoices = synth.getVoices?.() ?? [];
    if (latestVoices.length > 0) {
      session.voices = latestVoices;
    }

    const nextSentence = session.queue.shift() ?? '';
    if (!nextSentence) {
      pumpStreamingSpeechQueue();
      return;
    }

    const langPref = langPrefRef.current;
    const activeStyle = voiceStyleRef.current;
    const sentenceLang = resolveTtsUtteranceLang(nextSentence, langPref);
    const selection = pickSpeechSynthesisVoice(
      session.voices,
      sentenceLang,
      browserVoiceURIRef.current,
      activeStyle,
      {
        savedVoiceName: browserVoiceNameRef.current,
        savedVoiceLang: browserVoiceLangRef.current,
      }
    );

    if (!selection.voice) {
      streamingSpeechRef.current = null;
      clearTtsKeepAlive();
      setVoiceError(
        selection.missingSavedVoiceNotice ||
          formatNoVoiceError(selection.reason, sentenceLang)
      );
      setStatus('error');
      return;
    }

    if (selection.missingSavedVoiceNotice) {
      setVoiceWarning(selection.missingSavedVoiceNotice);
    } else if (selection.missingMaleHindiVoice) {
      setVoiceWarning(MISSING_MALE_HINDI_VOICE_MESSAGE);
    }

    session.speaking = true;
    setStatus('speaking');

    const utterance = new SpeechSynthesisUtterance(nextSentence);
    utterance.lang = selection.voice.lang || sentenceLang;
    utterance.rate = speechRateRef.current;
    utterance.pitch = speechPitchRef.current;
    try {
      utterance.voice = selection.voice;
    } catch {
      // Fallback to lang-based synthesis if browser rejects voice object
    }

    const pauseMs = getInterSentencePauseMs(activeStyle);
    const requestId = session.requestId;

    utterance.onend = () => {
      if (
        !streamingSpeechRef.current ||
        streamingSpeechRef.current.requestId !== requestId
      ) {
        return;
      }
      streamingSpeechRef.current.speaking = false;
      if (streamingSpeechRef.current.queue.length > 0) {
        clearSentencePauseTimer();
        sentencePauseTimerRef.current = setTimeout(() => {
          sentencePauseTimerRef.current = null;
          pumpStreamingSpeechQueue();
        }, pauseMs);
      } else {
        pumpStreamingSpeechQueue();
      }
    };

    utterance.onerror = (evt) => {
      if (
        !streamingSpeechRef.current ||
        streamingSpeechRef.current.requestId !== requestId
      ) {
        return;
      }
      const errCode = (evt as { error?: string }).error || '';
      streamingSpeechRef.current = null;
      clearTtsKeepAlive();
      clearSentencePauseTimer();
      setTtsFallbackActive(false);
      if (errCode === 'canceled' || errCode === 'interrupted') {
        setStatus('idle');
        return;
      }
      setVoiceError(
        errCode === 'voice-unavailable' || errCode === 'language-unavailable'
          ? formatNoVoiceError('missing-lang-voice', sentenceLang)
          : 'Browser voice playback failed. Check media volume and Chrome TTS voice settings on your device, then try again.'
      );
      setStatus('error');
    };

    if (!session.started) {
      session.started = true;
      session.onSpeechStart?.();
    }

    try {
      synth.resume?.();
    } catch {
      // Optional resume before speaking
    }
    try {
      synth.speak(utterance);
    } catch {
      streamingSpeechRef.current = null;
      clearTtsKeepAlive();
      clearSentencePauseTimer();
      setVoiceError(
        'Browser speech synthesis could not start. Check Chrome TTS voice settings on your device and try again.'
      );
      setStatus('error');
    }
  }, [clearHandsFreeRestartTimer, clearSentencePauseTimer, clearTtsKeepAlive]);

  const beginStreamingSpeech = useCallback(
    (streamOptions?: {
      allowWhenSessionStopped?: boolean;
      restartHandsFree?: boolean;
      onSpeechStart?: () => void;
    }): boolean => {
      if (voiceSessionStoppedRef.current && !streamOptions?.allowWhenSessionStopped) {
        return false;
      }
      if (
        typeof window === 'undefined' ||
        !('speechSynthesis' in window) ||
        typeof SpeechSynthesisUtterance === 'undefined'
      ) {
        setVoiceError(formatNoVoiceError('unsupported', 'en-IN'));
        setStatus('error');
        return false;
      }

      if (streamOptions?.restartHandsFree === false) {
        voiceSessionStoppedRef.current = true;
      }

      setVoiceError(null);
      setVoiceWarning(null);
      clearPendingSendTimer();
      stopListening();
      stopSpeaking();

      const synth = window.speechSynthesis;
      synth.cancel();

      const requestId = ++speakRequestIdRef.current;
      const voices = synth.getVoices?.() ?? [];
      streamingSpeechRef.current = {
        requestId,
        buffer: '',
        queue: [],
        speaking: false,
        finished: false,
        started: false,
        restartHandsFree: streamOptions?.restartHandsFree !== false,
        onSpeechStart: streamOptions?.onSpeechStart,
        voices,
      };

      clearTtsKeepAlive();
      ttsKeepAliveRef.current = setInterval(() => {
        if (
          !streamingSpeechRef.current ||
          streamingSpeechRef.current.requestId !== requestId
        ) {
          clearTtsKeepAlive();
          return;
        }
        try {
          if (synth.speaking && synth.paused) {
            synth.resume();
          }
        } catch {
          // Optional keep-alive
        }
      }, 4000);

      return true;
    },
    [clearPendingSendTimer, clearTtsKeepAlive, stopListening, stopSpeaking]
  );

  const pushStreamingSpeechDelta = useCallback(
    (deltaText: string) => {
      const session = streamingSpeechRef.current;
      if (!session || !deltaText) return;
      session.buffer += deltaText;
      const { sentences: ready, remainder } = extractCompleteSpeechSentences(session.buffer);
      if (ready.length > 0) {
        session.buffer = remainder;
        session.queue.push(...ready);
        if (!session.speaking) {
          pumpStreamingSpeechQueue();
        }
      }
    },
    [pumpStreamingSpeechQueue]
  );

  const finishStreamingSpeech = useCallback(() => {
    const session = streamingSpeechRef.current;
    if (!session) return;
    session.finished = true;
    const tail = sanitizeTextForSpeech(session.buffer);
    session.buffer = '';
    if (tail) {
      const remainingSentences = splitSpeechSentences(tail, 180);
      if (remainingSentences.length > 0) {
        session.queue.push(...remainingSentences);
      }
    }
    if (!session.speaking) {
      pumpStreamingSpeechQueue();
    }
  }, [pumpStreamingSpeechQueue]);

  const previewVoice = useCallback(
    (overrideLang?: VoiceLanguage) => {
      const sample = buildVoicePreviewText(
        voiceStyleRef.current,
        overrideLang ?? langPrefRef.current
      );
      void speak(
        sample,
        voiceStyleRef.current === 'tyler'
          ? 'Fenrir'
          : voiceStyleRef.current === 'friendly'
            ? 'Puck'
            : voiceSettings.voiceName,
        { allowWhenSessionStopped: true, restartHandsFree: false }
      );
    },
    [speak, voiceSettings.voiceName]
  );

  const previewSpecificVoice = useCallback(
    (targetVoice: SpeechSynthesisVoice) => {
      if (
        typeof window === 'undefined' ||
        !('speechSynthesis' in window) ||
        typeof SpeechSynthesisUtterance === 'undefined'
      ) {
        setVoiceError(formatNoVoiceError('unsupported', targetVoice.lang || 'en-IN'));
        setStatus('error');
        return;
      }

      setVoiceError(null);
      clearPendingSendTimer();
      stopListening();
      stopSpeaking();

      const requestId = ++speakRequestIdRef.current;
      const synth = window.speechSynthesis;
      const sampleLang: VoiceLanguage = isHindiVoice(targetVoice) ? 'hi-IN' : 'en-IN';
      const sampleText = buildVoicePreviewText(voiceStyleRef.current, sampleLang);

      const utterance = new SpeechSynthesisUtterance(sampleText);
      utterance.lang = targetVoice.lang || sampleLang;
      utterance.rate = speechRateRef.current;
      utterance.pitch = speechPitchRef.current;
      try {
        utterance.voice = targetVoice;
      } catch {
        // Fallback to lang-based synthesis if browser rejects voice object
      }

      setStatus('speaking');

      utterance.onend = () => {
        if (requestId !== speakRequestIdRef.current) return;
        setStatus('idle');
      };

      utterance.onerror = (evt) => {
        if (requestId !== speakRequestIdRef.current) return;
        const errCode = (evt as { error?: string }).error || '';
        if (errCode === 'canceled' || errCode === 'interrupted') {
          setStatus('idle');
          return;
        }
        setVoiceError(
          `Could not preview "${targetVoice.name}". Check media volume and device TTS settings.`
        );
        setStatus('error');
      };

      try {
        synth.resume?.();
      } catch {
        // Optional resume before speaking
      }
      try {
        synth.speak(utterance);
      } catch {
        setVoiceError(
          `Could not preview "${targetVoice.name}". Check Chrome TTS settings on your device.`
        );
        setStatus('error');
      }
    },
    [clearPendingSendTimer, stopListening, stopSpeaking]
  );

  const cancelPendingVoiceSend = useCallback(() => {
    const cancelledText = pendingSendTextRef.current;
    clearPendingSendTimer();
    setStatus((prev) => (prev === 'pending_send' ? 'idle' : prev));
    if (cancelledText) {
      cancelCallbackRef.current?.(cancelledText);
    }
  }, [clearPendingSendTimer]);

  const stopVoiceSession = useCallback(() => {
    voiceSessionStoppedRef.current = true;
    clearSilenceTimer();
    clearPendingSendTimer();
    clearHandsFreeRestartTimer();
    stopListening();
    stopSpeaking();
    setInterimText('');
    setVoiceError(null);
    setStatus('idle');
  }, [
    clearHandsFreeRestartTimer,
    clearPendingSendTimer,
    clearSilenceTimer,
    stopListening,
    stopSpeaking,
  ]);

  const finalizeVoiceTranscript = useCallback(
    (rawTranscript: string) => {
      if (voiceSessionStoppedRef.current) {
        setStatus('idle');
        return;
      }
      const cleaned = rawTranscript.trim();
      if (!isValidVoiceTranscript(cleaned)) {
        setStatus('idle');
        return;
      }
      if (!autoSendRef.current) {
        setStatus('idle');
        speechCallbackRef.current(cleaned, false);
        return;
      }
      clearPendingSendTimer();
      pendingSendTextRef.current = cleaned;
      setPendingVoiceSend(cleaned);
      setStatus('pending_send');
      pendingSendTimerRef.current = setTimeout(() => {
        pendingSendTimerRef.current = null;
        pendingSendTextRef.current = null;
        setPendingVoiceSend(null);
        if (voiceSessionStoppedRef.current) {
          setStatus('idle');
          return;
        }
        setStatus('idle');
        speechCallbackRef.current(cleaned, true);
      }, VOICE_CANCEL_WINDOW_MS);
    },
    [clearPendingSendTimer]
  );

  const startRecordingFallback = useCallback(async () => {
    voiceSessionStoppedRef.current = false;
    clearSilenceTimer();
    clearPendingSendTimer();
    clearHandsFreeRestartTimer();
    setVoiceError(null);
    stopSpeaking();

    if (!recorderSupported) {
      setVoiceError('Microphone recording is unavailable in this browser.');
      setStatus('error');
      return;
    }

    const access = await ensureMicrophoneAccess(true);
    if (!access.ok || !access.stream) {
      stopMetering();
      return;
    }

    if (voiceSessionStoppedRef.current) {
      access.stream.getTracks().forEach((t) => t.stop());
      stopMetering();
      setStatus('idle');
      return;
    }

    try {
      const stream = access.stream;
      streamRef.current = stream;
      void startMicMetering(stream);

      const mimeType = pickSupportedRecorderMimeType((m) =>
        MediaRecorder.isTypeSupported(m)
      );
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (evt) => {
        if (evt.data.size > 0) {
          audioChunksRef.current.push(evt.data);
        }
      };

      recorder.onstop = async () => {
        stopMetering();
        const resolvedMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: resolvedMime });
        audioChunksRef.current = [];
        mediaRecorderRef.current = null;

        if (voiceSessionStoppedRef.current || blob.size < 400) {
          setStatus('idle');
          return;
        }

        setStatus('transcribing');
        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const result = String(reader.result || '');
              resolve(result.split(',')[1] || '');
            };
            reader.onerror = () => reject(new Error('Failed to read audio.'));
            reader.readAsDataURL(blob);
          });

          const res = await authFetchRef.current('/api/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64: base64,
              mimeType: resolvedMime,
              language: langPrefRef.current,
            }),
          });
          const data = (await res.json()) as { transcript?: string; error?: string };
          if (!res.ok) {
            setVoiceError(data.error || 'Audio transcription failed.');
            setStatus('error');
            return;
          }
          const transcript = (data.transcript || '').trim();
          if (!transcript) {
            setVoiceError('No speech was detected in the recording. Please try again.');
            setStatus('idle');
            return;
          }
          finalizeVoiceTranscript(transcript);
        } catch {
          setVoiceError('Could not transcribe voice recording. Check your connection.');
          setStatus('error');
        }
      };

      recorder.start();
      setStatus('recording');
    } catch (err) {
      stopMetering();
      const classified = classifyMicrophoneError(err);
      if (classified.denied) setMicPermission('denied');
      setVoiceError(classified.message);
      setStatus('error');
    }
  }, [
    clearHandsFreeRestartTimer,
    clearPendingSendTimer,
    clearSilenceTimer,
    ensureMicrophoneAccess,
    finalizeVoiceTranscript,
    recorderSupported,
    startMicMetering,
    stopMetering,
    stopSpeaking,
  ]);

  const startLiveDictation = useCallback(async () => {
    voiceSessionStoppedRef.current = false;
    clearSilenceTimer();
    clearRecognitionRestartTimer();
    clearPendingSendTimer();
    clearHandsFreeRestartTimer();
    setVoiceError(null);
    stopSpeaking();
    suppressRecognitionRestartRef.current = false;
    manualSendRequestedRef.current = false;
    finishedBySilenceRef.current = false;
    sessionCommittedTranscriptRef.current = '';
    sessionLatestTranscriptRef.current = '';
    sessionLastActivityMsRef.current = Date.now();
    silentRestartCountRef.current = 0;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort?.();
      } catch {
        // Ignore cleanup error
      }
      recognitionRef.current = null;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      await startRecordingFallback();
      return;
    }

    // Clear explicit microphone permission check before starting SpeechRecognition;
    // release test stream immediately so Android Chrome audio focus doesn't collide.
    const access = await ensureMicrophoneAccess(false);
    if (!access.ok) {
      return;
    }

    if (voiceSessionStoppedRef.current) {
      setStatus('idle');
      return;
    }

    const sessionId = ++recognitionSessionIdRef.current;

    const finalizeSession = (rawText?: string) => {
      if (sessionId !== recognitionSessionIdRef.current) return;
      clearSilenceTimer();
      clearRecognitionRestartTimer();
      recognitionRef.current = null;
      stopMetering();
      const text = (
        rawText ??
        sessionLatestTranscriptRef.current ??
        sessionCommittedTranscriptRef.current
      ).trim();
      sessionCommittedTranscriptRef.current = '';
      sessionLatestTranscriptRef.current = '';
      silentRestartCountRef.current = 0;
      manualSendRequestedRef.current = false;
      finishedBySilenceRef.current = false;
      setInterimText('');
      if (voiceSessionStoppedRef.current) {
        setStatus('idle');
        return;
      }
      finalizeVoiceTranscript(text);
    };

    const scheduleSilenceSend = () => {
      clearSilenceTimer();
      if (
        !sessionLatestTranscriptRef.current.trim() ||
        voiceSessionStoppedRef.current ||
        sessionId !== recognitionSessionIdRef.current
      ) {
        return;
      }
      const waitMs = getVoiceSilenceTimeoutMs(silenceWaitSecRef.current);
      silenceTimerRef.current = setTimeout(() => {
        silenceTimerRef.current = null;
        if (sessionId !== recognitionSessionIdRef.current) return;
        if (voiceSessionStoppedRef.current) {
          setStatus('idle');
          return;
        }
        finishedBySilenceRef.current = true;
        clearRecognitionRestartTimer();
        if (recognitionRef.current) {
          try {
            recognitionRef.current.stop();
          } catch {
            finalizeSession();
          }
          return;
        }
        // Recognition ended early and is between silent restarts — send accumulated text now
        finalizeSession();
      }, waitMs);
    };

    const launchRecognitionInstance = () => {
      if (
        sessionId !== recognitionSessionIdRef.current ||
        voiceSessionStoppedRef.current ||
        suppressRecognitionRestartRef.current ||
        finishedBySilenceRef.current ||
        manualSendRequestedRef.current
      ) {
        return;
      }

      try {
        const recognition = new Ctor();
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.lang = resolveSpeechRecognitionLang(langPrefRef.current);
        recognitionRef.current = recognition;

        let instanceFinals = '';
        let instanceLatest = '';
        let hadError = false;
        let softRestartRequested = false;
        let fallbackTriggered = false;

        const commitInstanceText = () => {
          const piece = (instanceFinals || instanceLatest).trim();
          if (piece) {
            sessionCommittedTranscriptRef.current = mergeSpeechTranscriptSegments(
              sessionCommittedTranscriptRef.current,
              piece
            );
            sessionLatestTranscriptRef.current = sessionCommittedTranscriptRef.current;
          }
        };

        const queueSilentRestart = (errorCode?: string) => {
          const shouldRestart = shouldSilentlyRestartRecognition({
            sessionStopped: voiceSessionStoppedRef.current,
            suppressRestart: suppressRecognitionRestartRef.current,
            finishedBySilence: finishedBySilenceRef.current,
            manualSendRequested: manualSendRequestedRef.current,
            fallbackTriggered,
            hasTranscript: Boolean(sessionLatestTranscriptRef.current.trim()),
            silenceTimerActive: silenceTimerRef.current !== null,
            restartCount: silentRestartCountRef.current,
            elapsedSinceActivityMs: Date.now() - sessionLastActivityMsRef.current,
            errorCode,
          });
          if (!shouldRestart || sessionId !== recognitionSessionIdRef.current) {
            return false;
          }
          silentRestartCountRef.current += 1;
          clearRecognitionRestartTimer();
          recognitionRestartTimerRef.current = setTimeout(() => {
            recognitionRestartTimerRef.current = null;
            launchRecognitionInstance();
          }, 90);
          return true;
        };

        recognition.onresult = (event) => {
          if (sessionId !== recognitionSessionIdRef.current) return;
          let finals = '';
          let interim = '';
          for (let i = 0; i < event.results.length; i++) {
            const piece = event.results[i][0]?.transcript ?? '';
            if (event.results[i].isFinal) {
              finals += `${piece} `;
            } else {
              interim += piece;
            }
          }
          instanceFinals = finals.trim();
          instanceLatest = `${instanceFinals} ${interim}`.trim();

          const merged = mergeSpeechTranscriptSegments(
            sessionCommittedTranscriptRef.current,
            instanceLatest
          );
          const didAdvance = merged !== sessionLatestTranscriptRef.current;
          sessionLatestTranscriptRef.current = merged;
          setInterimText(merged);

          if (merged.length > 0 && didAdvance) {
            sessionLastActivityMsRef.current = Date.now();
            silentRestartCountRef.current = 0;
            scheduleSilenceSend();
          }
        };

        recognition.onerror = (event) => {
          if (sessionId !== recognitionSessionIdRef.current) return;
          hadError = true;
          recognitionRef.current = null;

          if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            clearSilenceTimer();
            clearRecognitionRestartTimer();
            stopMetering();
            setInterimText('');
            setMicPermission('denied');
            setVoiceError(classifyMicrophoneError({ error: event.error }).message);
            setStatus('error');
            return;
          }

          if (
            (event.error === 'network' || event.error === 'audio-capture') &&
            recorderSupported &&
            !suppressRecognitionRestartRef.current
          ) {
            clearSilenceTimer();
            clearRecognitionRestartTimer();
            stopMetering();
            fallbackTriggered = true;
            void startRecordingFallback();
            return;
          }

          if (event.error === 'aborted') {
            commitInstanceText();
            if (
              (finishedBySilenceRef.current || manualSendRequestedRef.current) &&
              !voiceSessionStoppedRef.current &&
              !suppressRecognitionRestartRef.current &&
              sessionLatestTranscriptRef.current.trim()
            ) {
              finalizeSession();
              return;
            }
            if (queueSilentRestart('aborted')) {
              return;
            }
            clearSilenceTimer();
            stopMetering();
            setInterimText('');
            manualSendRequestedRef.current = false;
            setStatus((prev) =>
              prev === 'listening' || prev === 'recording' ? 'idle' : prev
            );
            return;
          }

          if (event.error === 'no-speech') {
            commitInstanceText();
            if (queueSilentRestart('no-speech')) {
              softRestartRequested = true;
              return;
            }
            clearSilenceTimer();
            stopMetering();
            const existing = sessionLatestTranscriptRef.current.trim();
            if (existing) {
              finalizeSession(existing);
              return;
            }
            setInterimText('');
            setVoiceError('No speech heard. Tap the mic and speak clearly.');
            setStatus('idle');
            return;
          }

          clearSilenceTimer();
          clearRecognitionRestartTimer();
          stopMetering();
          setInterimText('');
          setVoiceError(classifyMicrophoneError({ error: event.error }).message);
          setStatus('error');
        };

        recognition.onend = () => {
          if (sessionId !== recognitionSessionIdRef.current) return;
          recognitionRef.current = null;
          if (fallbackTriggered || (hadError && !softRestartRequested)) {
            return;
          }
          if (softRestartRequested) {
            return;
          }

          commitInstanceText();

          const wasManualSend = manualSendRequestedRef.current;
          const wasSilenceEnd = finishedBySilenceRef.current;
          if (
            voiceSessionStoppedRef.current ||
            (!wasSilenceEnd && !wasManualSend && suppressRecognitionRestartRef.current)
          ) {
            clearSilenceTimer();
            clearRecognitionRestartTimer();
            stopMetering();
            setInterimText('');
            setStatus((prev) =>
              prev === 'listening' || prev === 'recording' ? 'idle' : prev
            );
            return;
          }

          if (wasSilenceEnd || wasManualSend) {
            finalizeSession();
            return;
          }

          // Android Chrome ended recognition early before full silence wait elapsed:
          // silently restart without clearing the silence timer or losing/duplicating text.
          if (queueSilentRestart()) {
            return;
          }

          finalizeSession();
        };

        setStatus('listening');
        recognition.start();
      } catch (err) {
        if (sessionId !== recognitionSessionIdRef.current) return;
        const existing = sessionLatestTranscriptRef.current.trim();
        if (existing && (finishedBySilenceRef.current || manualSendRequestedRef.current)) {
          finalizeSession(existing);
          return;
        }
        if (recorderSupported && !existing) {
          void startRecordingFallback();
          return;
        }
        clearSilenceTimer();
        clearRecognitionRestartTimer();
        stopMetering();
        setInterimText('');
        const classified = classifyMicrophoneError(err);
        setVoiceError(classified.message);
        setStatus('error');
      }
    };

    launchRecognitionInstance();
  }, [
    clearHandsFreeRestartTimer,
    clearPendingSendTimer,
    clearRecognitionRestartTimer,
    clearSilenceTimer,
    ensureMicrophoneAccess,
    finalizeVoiceTranscript,
    recorderSupported,
    startRecordingFallback,
    stopMetering,
    stopSpeaking,
  ]);

  startLiveDictationRef.current = startLiveDictation;

  useEffect(() => {
    if (status !== 'listening' && status !== 'recording') {
      setListeningElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setListeningElapsedSec(0);
    const id = setInterval(() => {
      setListeningElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [status]);

  useEffect(() => {
    return () => {
      stopVoiceSession();
    };
  }, [stopVoiceSession]);

  return {
    status,
    interimText,
    listeningElapsedSec,
    pendingVoiceSend,
    audioLevel,
    voiceError,
    voiceWarning,
    micPermission,
    ttsFallbackActive,
    availableVoices,
    speechSupported,
    clearVoiceError: () => {
      setVoiceError(null);
      setStatus((prev) => (prev === 'error' ? 'idle' : prev));
    },
    clearVoiceWarning: () => {
      setVoiceWarning(null);
    },
    startLiveDictation,
    startRecordingFallback,
    cancelPendingVoiceSend,
    stopVoiceSession,
    stopListening,
    stopListeningAndSend,
    speak,
    beginStreamingSpeech,
    pushStreamingSpeechDelta,
    finishStreamingSpeech,
    previewVoice,
    previewSpecificVoice,
    stopSpeaking,
  };
}
