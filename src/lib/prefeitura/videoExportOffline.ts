// Exportação quadro a quadro (WebCodecs via mediabunny).
//
// O MediaRecorder grava em tempo real: qualquer engasgo do PC, ou a aba em
// segundo plano, vira travamento permanente no arquivo. Aqui cada frame é
// decodificado, desenhado e codificado com o timestamp exato — se o PC for
// lento a geração demora mais, mas o vídeo sai fluido do mesmo jeito.
import type { VideoExportResult } from "@/hooks/useCanvasVideoExport";
import {
  CROSSFADE_MS,
  VIDEO_HEIGHT,
  VIDEO_WIDTH,
  drawFrame,
  getSegmentOffsets,
  type LoadedAssets,
  type VideoConfig,
} from "@/lib/prefeitura/videoTimeline";

const FPS = 30;
const BITRATE = 8_000_000;

export interface OfflineExportOptions {
  assets: LoadedAssets;
  config: VideoConfig;
  segmentDurations: number[];
  onProgress?: (progress: number) => void;
}

/**
 * Gera o MP4 sem depender de tempo real. Devolve null quando o navegador não
 * consegue codificar H.264 ou decodificar algum dos vídeos — quem chama cai na
 * gravação em tempo real.
 */
export async function exportVideoOffline({
  assets,
  config,
  segmentDurations,
  onProgress,
}: OfflineExportOptions): Promise<VideoExportResult | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoDecoder === "undefined") return null;

  const mb = await import("mediabunny");
  const canEncode = await mb.canEncodeVideo("avc", {
    width: VIDEO_WIDTH,
    height: VIDEO_HEIGHT,
    bitrate: BITRATE,
  });
  if (!canEncode) return null;

  const offsets = getSegmentOffsets(segmentDurations);
  const totalMs = segmentDurations.reduce((a, b) => a + b, 0);
  const totalFrames = Math.max(1, Math.round((totalMs / 1000) * FPS));
  const frameMs = 1000 / FPS;

  const inputs: Array<{ dispose: () => void }> = [];
  const iterators: Array<AsyncGenerator<{ canvas: HTMLCanvasElement | OffscreenCanvas } | null, void, unknown> | null> = [];
  // Frames em que cada mídia aparece (inclui o crossfade de entrada)
  const firstFrame = offsets.map((o, i) => Math.max(0, Math.floor((i > 0 ? o - CROSSFADE_MS : o) / frameMs)));
  const lastFrame = offsets.map((o, i) => Math.min(totalFrames - 1, Math.ceil((o + segmentDurations[i]) / frameMs)));

  let output: InstanceType<typeof mb.Output> | null = null;
  try {
    for (let i = 0; i < assets.media.length; i++) {
      const el = assets.media[i];
      if (!(el instanceof HTMLVideoElement)) {
        iterators.push(null);
        continue;
      }
      const blob = await (await fetch(el.src)).blob();
      const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS });
      inputs.push(input);
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) return null;
      const start = await track.getFirstTimestamp();
      const sink = new mb.CanvasSink(track, { poolSize: 2 });
      const timestamps = function* () {
        for (let f = firstFrame[i]; f <= lastFrame[i]; f++) {
          yield start + Math.max(0, f * frameMs - offsets[i]) / 1000;
        }
      };
      iterators.push(sink.canvasesAtTimestamps(timestamps()));
    }

    const canvas = document.createElement("canvas");
    canvas.width = VIDEO_WIDTH;
    canvas.height = VIDEO_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const target = new mb.BufferTarget();
    output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target });
    const source = new mb.CanvasSource(canvas, { codec: "avc", bitrate: BITRATE, keyFrameInterval: 2 });
    output.addVideoTrack(source, { frameRate: FPS });
    await output.start();

    const frameAssets: LoadedAssets = { mask: assets.mask, media: [...assets.media] };
    for (let f = 0; f < totalFrames; f++) {
      for (let i = 0; i < iterators.length; i++) {
        const iterator = iterators[i];
        if (!iterator || f < firstFrame[i] || f > lastFrame[i]) continue;
        const { value } = await iterator.next();
        // Sem frame novo (fim do arquivo): mantém o último desenhado
        if (value) frameAssets.media[i] = value.canvas;
      }
      drawFrame(ctx, frameAssets, config, f * frameMs);
      await source.add(f / FPS, 1 / FPS);
      if (f % 10 === 0) onProgress?.(f / totalFrames);
    }

    await output.finalize();
    onProgress?.(1);
    if (!target.buffer) return null;
    return {
      blob: new Blob([target.buffer], { type: "video/mp4" }),
      mimeType: "video/mp4",
      extension: "mp4",
    };
  } catch (error) {
    if (output && output.state !== "finalized") await output.cancel().catch(() => undefined);
    throw error;
  } finally {
    for (const iterator of iterators) await iterator?.return().catch(() => undefined);
    for (const input of inputs) input.dispose();
  }
}
