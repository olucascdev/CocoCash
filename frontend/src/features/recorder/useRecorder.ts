"use client";
// Gravador (spec §4.3, §5.1): toque inicia, novo toque para; Cancelar; limite de duração;
// guarda contra duplo toque; microfone liberado ao encerrar/cancelar/sair/ocultar a tela.
import { useCallback, useEffect, useRef, useState } from "react";
import { isoWithOffset } from "@/lib/format";

export const MAX_RECORDING_MS = 15_000;
const TOGGLE_GUARD_MS = 600;

export type RecorderStatus = "idle" | "requesting" | "recording" | "stopping";
export type RecorderError = "denied" | "no_mic" | "unsupported" | "insecure" | "empty" | "failed";

export type Recording = {
  operationId: string;
  soldAt: string;
  blob: Blob;
  mimeType: string;
  durationMs: number;
};

const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

export function pickMimeType(isSupported?: (t: string) => boolean): string | undefined {
  if (!isSupported) return undefined;
  return MIME_CANDIDATES.find((t) => {
    try {
      return isSupported(t);
    } catch {
      return false;
    }
  });
}

export function newOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Fallback RFC 4122 v4 com getRandomValues (contextos seguros antigos).
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

type Session = {
  operationId: string;
  soldAt: string;
  startedAt: number;
  stream: MediaStream;
  recorder: MediaRecorder;
  chunks: Blob[];
  mimeType: string;
  cancelled: boolean;
  timer: ReturnType<typeof setInterval> | null;
};

export function useRecorder(opts: { onComplete: (r: Recording) => void; maxMs?: number }) {
  const maxMs = opts.maxMs ?? MAX_RECORDING_MS;
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [error, setError] = useState<RecorderError | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const session = useRef<Session | null>(null);
  const lastToggle = useRef(0);
  const statusRef = useRef<RecorderStatus>("idle");
  const onCompleteRef = useRef(opts.onComplete);

  useEffect(() => {
    onCompleteRef.current = opts.onComplete;
  }, [opts.onComplete]);

  const setBoth = (s: RecorderStatus) => {
    statusRef.current = s;
    setStatus(s);
  };

  const releaseStream = (s: Session) => {
    if (s.timer) clearInterval(s.timer);
    s.timer = null;
    s.stream.getTracks().forEach((t) => t.stop());
  };

  /** Encerra a gravação; se `cancel`, descarta o áudio. */
  const finish = useCallback((cancel: boolean) => {
    const s = session.current;
    if (!s) return;
    s.cancelled = s.cancelled || cancel;
    if (s.recorder.state !== "inactive") {
      setBoth("stopping");
      try {
        s.recorder.stop(); // onstop libera o microfone e entrega o áudio
      } catch {
        releaseStream(s);
        session.current = null;
        setBoth("idle");
      }
    } else {
      releaseStream(s);
    }
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (typeof window === "undefined") return;
    if (!window.isSecureContext) {
      setError("insecure");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("unsupported");
      return;
    }
    // Instante e UUID gerados no início (spec §5.1.1).
    const operationId = newOperationId();
    const soldAt = isoWithOffset();
    setBoth("requesting");

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
    } catch (e) {
      const name = (e as DOMException)?.name;
      setError(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" ? "no_mic" : "failed");
      setBoth("idle");
      return;
    }
    // Saiu da tela enquanto pedia permissão: não manter o microfone.
    if (statusRef.current !== "requesting" || document.visibilityState === "hidden") {
      stream.getTracks().forEach((t) => t.stop());
      setBoth("idle");
      return;
    }

    const mimeType = pickMimeType(MediaRecorder.isTypeSupported?.bind(MediaRecorder));
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      setError("unsupported");
      setBoth("idle");
      return;
    }

    const s: Session = {
      operationId,
      soldAt,
      startedAt: Date.now(),
      stream,
      recorder,
      chunks: [],
      mimeType: recorder.mimeType || mimeType || "audio/webm",
      cancelled: false,
      timer: null,
    };
    session.current = s;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) s.chunks.push(ev.data);
    };
    recorder.onerror = () => {
      s.cancelled = true;
      setError("failed");
    };
    recorder.onstop = () => {
      releaseStream(s);
      if (session.current === s) session.current = null;
      setBoth("idle");
      setElapsedMs(0);
      if (s.cancelled) return;
      const blob = new Blob(s.chunks, { type: s.mimeType });
      if (blob.size === 0) {
        setError("empty");
        return;
      }
      onCompleteRef.current({
        operationId: s.operationId,
        soldAt: s.soldAt,
        blob,
        mimeType: s.mimeType,
        durationMs: Date.now() - s.startedAt,
      });
    };
    // Interrupção do dispositivo (ligação, microfone removido): encerra e salva.
    stream.getTracks().forEach((t) => t.addEventListener("ended", () => finish(false)));

    recorder.start(1000);
    setElapsedMs(0);
    setBoth("recording");
    s.timer = setInterval(() => {
      const el = Date.now() - s.startedAt;
      setElapsedMs(el);
      if (el >= maxMs) finish(false);
    }, 200);
  }, [finish, maxMs]);

  /** Toque no microfone: inicia ou para. Ignora toques repetidos muito rápidos. */
  const toggle = useCallback(() => {
    const now = Date.now();
    if (now - lastToggle.current < TOGGLE_GUARD_MS) return;
    lastToggle.current = now;
    const st = statusRef.current;
    if (st === "idle") void start();
    else if (st === "recording") finish(false);
    else if (st === "requesting") {
      // ainda pedindo permissão: não inicia nova gravação
    }
  }, [finish, start]);

  const cancel = useCallback(() => {
    if (statusRef.current === "requesting") setBoth("idle");
    finish(true);
  }, [finish]);

  // Tela oculta (troca de app, bloqueio): encerra e salva o que foi gravado.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "hidden") {
        if (statusRef.current === "requesting") setBoth("idle");
        finish(false);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onVis);
    };
  }, [finish]);

  // Saiu da tela (desmontou): encerra e salva; nunca deixa o microfone aberto.
  useEffect(() => () => finish(false), [finish]);

  return { status, error, elapsedMs, maxMs, toggle, cancel, clearError: () => setError(null) };
}
