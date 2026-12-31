import { useCallback, useEffect, useRef, useState } from 'react';

type Recognition = EventTarget & { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void };
type RecognitionWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
type Result = { isFinal: boolean; 0: { transcript: string } };
type Capture = { recognition: Recognition; timeout: number; transcript: string; finish: () => void };

export function useDeskVoice(scope: string, fa: boolean, onTranscript: (text: string) => void, context = '') {
  const [phase, setPhase] = useState<'idle' | 'listening' | 'finishing'>('idle');
  const [message, setMessage] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const capture = useRef<Capture | null>(null);
  const playing = useRef<SpeechSynthesisUtterance | null>(null);
  const insert = useRef(onTranscript);
  insert.current = onTranscript;
  const tr = (en: string, f: string) => fa ? f : en;

  const release = useCallback(() => {
    const active = capture.current;
    capture.current = null;
    if (active) { clearTimeout(active.timeout); active.recognition.abort(); }
    if (playing.current) { playing.current = null; window.speechSynthesis.cancel(); }
  }, []);
  useEffect(() => {
    setPhase('idle'); setSpeaking(false); setMessage('');
    const onHide = () => { release(); setPhase('idle'); setSpeaking(false); setMessage(''); };
    window.addEventListener('pagehide', onHide);
    return () => { window.removeEventListener('pagehide', onHide); release(); };
  }, [scope, release]);

  function stopCapture() {
    const active = capture.current;
    if (!active || phase === 'finishing') return;
    setPhase('finishing');
    setMessage(tr('Finishing transcription…', 'در حال تبدیل گفتار به متن…'));
    clearTimeout(active.timeout);
    active.timeout = window.setTimeout(active.finish, 5000);
    try { active.recognition.stop(); } catch { active.finish(); }
  }

  function toggle() {
    if (capture.current) return stopCapture();
    const browser = window as RecognitionWindow;
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Speech || !window.isSecureContext) {
      setMessage(tr('This page cannot start dictation. Use browser HTTPS or your device keyboard’s microphone.', 'دیکته در این صفحه در دسترس نیست. از HTTPS یا میکروفون صفحه‌کلید دستگاه استفاده کنید.'));
      return;
    }
    if (playing.current) { window.speechSynthesis.cancel(); playing.current = null; setSpeaking(false); }
    const recognition = new Speech();
    // The recognition API needs a locale before recording starts.
    recognition.lang = /[\u0600-\u06ff]/.test(context) ? 'fa-IR' : /[a-z]/i.test(context) ? 'en-US' : fa ? 'fa-IR' : 'en-US';
    recognition.continuous = true;
    recognition.interimResults = false;
    const finish = (error?: string) => {
      if (capture.current !== active) return;
      release(); setPhase('idle');
      if (active.transcript) insert.current(active.transcript);
      setMessage(error ?? (active.transcript ? tr('Transcript added. Review and send when ready.', 'متن به پیش‌نویس اضافه شد. بررسی کنید و بفرستید.') : tr('No speech detected. Try again or type your message.', 'گفتاری دریافت نشد. دوباره امتحان کنید یا پیام را بنویسید.')));
    };
    const active: Capture = { recognition, transcript: '', timeout: 0, finish };
    recognition.addEventListener('result', event => {
      if (capture.current !== active) return;
      const { results } = event as Event & { results: ArrayLike<Result> };
      active.transcript = Array.from(results).filter(result => result.isFinal).map(result => result[0].transcript.trim()).filter(Boolean).join(' ').slice(0, 4000);
    });
    recognition.addEventListener('end', () => finish());
    recognition.addEventListener('error', event => {
      const code = (event as Event & { error: string }).error;
      const blocked = code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture';
      finish(blocked ? tr('Allow microphone access in browser settings and try again.', 'از تنظیمات مرورگر دسترسی میکروفون را فعال کنید.')
        : code === 'no-speech' ? undefined : tr('The browser’s speech service could not transcribe this audio. Try your device keyboard’s microphone.', 'سرویس گفتار مرورگر نتوانست صدا را به متن تبدیل کند. می‌توانید از میکروفون صفحه‌کلید استفاده کنید.'));
    });
    capture.current = active;
    setPhase('listening');
    setMessage(tr('Listening. Your browser provides speech recognition.', 'در حال شنیدن. تبدیل گفتار به متن را مرورگر انجام می‌دهد.'));
    try { recognition.start(); active.timeout = window.setTimeout(stopCapture, 60000); }
    catch { finish(tr('Could not start the microphone.', 'میکروفون باز نشد.')); }
  }

  function cancel() {
    release(); setPhase('idle'); setSpeaking(false); setMessage('');
  }

  function speak(raw: string) {
    if (speaking) { cancel(); return; }
    const content = raw.replace(/```[\s\S]*?```/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' ').replace(/[*#`_]/g, '').trim();
    if (!content) return;
    const language = /[\u0600-\u06ff]/.test(content) ? 'fa-IR' : 'en-US';
    const synthesis = window.speechSynthesis;
    const voices = synthesis.getVoices();
    const voice = voices.find(option => option.lang.toLowerCase().startsWith(language.slice(0, 2)));
    if (voices.length && !voice) { setMessage(tr('This device has no voice for the reply’s language.', 'برای زبان این پاسخ، صدای خواندن روی دستگاه موجود نیست.')); return; }
    const reply = new SpeechSynthesisUtterance(content.slice(0, 1200));
    reply.lang = language;
    if (voice) reply.voice = voice;
    const ended = () => { if (playing.current === reply) { playing.current = null; setSpeaking(false); } };
    reply.onend = ended;
    reply.onerror = () => {
      if (playing.current !== reply) return;
      ended(); setMessage(tr('The device could not read this reply aloud.', 'دستگاه نتوانست این پاسخ را بخواند.'));
    };
    playing.current = reply;
    setMessage(''); setSpeaking(true); synthesis.speak(reply);
  }

  return { phase, message, speaking, toggle, cancel, speak, canSpeak: 'speechSynthesis' in window && typeof SpeechSynthesisUtterance === 'function' };
}
