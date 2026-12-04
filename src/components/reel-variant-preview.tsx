import { useEffect, useState } from "react";
import { neonClient } from "../lib/neon-client";
import { ReelVideo } from "../lib/private-media";

type VoiceAssessment = { winner?: string; note?: string; costUsd?: number | null };

const voiceLabels: Record<string, string> = {
  "gpt-audio-1.5": "Coral · OpenAI Audio 1.5",
  "gpt-realtime-2.1": "Cedar · OpenAI Realtime 2.1",
  "gpt-realtime-2.1-mini": "OpenAI Realtime 2.1 mini",
  "kokoro-82m-v1.0": "Sara",
};

/** Video preview for REEL variants in Revisioni. Reads only the profile's own VIDEO asset through RLS. */
export function ReelVariantPreview({ profileId, contentId, videoAssetId, posterUrl, onPlaybackComplete }: { profileId: string; contentId: string; videoAssetId: string | null; posterUrl?: string | null; onPlaybackComplete?: () => void }) {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [comparison, setComparison] = useState<{ saraUrl: string | null; cost: number | null; model: string | null; assessment?: VoiceAssessment } | null>(null);
  const [state, setState] = useState<"LOADING" | "READY" | "MISSING">("LOADING");
  useEffect(() => {
    if (!videoAssetId) {
      setVideoUrl(null);
      setState("MISSING");
      return;
    }
    let cancelled = false;
    setVideoUrl(null);
    setComparison(null);
    setState("LOADING");
    void neonClient.from("assets").select("storage_url,metadata").eq("id", videoAssetId).eq("profile_id", profileId).eq("content_id", contentId).eq("kind", "VIDEO").limit(1)
      .then((result) => {
        if (cancelled) return;
        const row = (result.data ?? [])[0] as { storage_url?: string; metadata?: Record<string, unknown> } | undefined;
        if (row?.metadata?.design_renderer === "remotion-vector") {
          const sample = row.metadata.sara_sample_url;
          const narration = row.metadata.narration as { model?: unknown } | undefined;
          const assessment = row.metadata.voice_assessment as VoiceAssessment | undefined;
          setComparison({ saraUrl: typeof sample === "string" && /^https:\/\/[a-z\d-]+\.public\.blob\.vercel-storage\.com\//i.test(sample) ? sample : null,
            cost: typeof row.metadata.openai_cost_usd === "number" ? row.metadata.openai_cost_usd : null,
            model: typeof narration?.model === "string" ? narration.model : null, assessment });
        }
        setVideoUrl(row?.storage_url ?? null);
        setState(row?.storage_url ? "READY" : "MISSING");
      });
    return () => { cancelled = true; };
  }, [profileId, contentId, videoAssetId]);
  if (state === "LOADING") return <div className="no-image-state">Caricamento anteprima video…</div>;
  if (!videoUrl) return <div className="no-image-state">Video del Reel non trovato: rigeneralo dalla pagina Contenuti.</div>;
  return <figure className="approval-image">
    <ReelVideo profileId={profileId} src={videoUrl} poster={posterUrl ?? null}
      style={{ width: "100%", maxWidth: 320, aspectRatio: "9 / 16", borderRadius: 14, background: "#111713" }}
      onEnded={({ currentTarget: video }) => {
        let watched = 0;
        for (let i = 0; i < video.played.length; i++) watched += video.played.end(i) - video.played.start(i);
        if (Number.isFinite(video.duration) && watched >= video.duration - 0.4 && !video.muted && video.volume > 0) onPlaybackComplete?.();
      }} />
    <figcaption>Reel 9:16 · MP4 H.264/AAC con sottotitoli{videoUrl.startsWith("private:") ? " · archivio privato" : ""}</figcaption>
    {comparison && <div>
      <p>Voce del video · {voiceLabels[comparison.model ?? ""] ?? "OpenAI"}{comparison.cost !== null ? ` · costo API registrato ${comparison.cost.toLocaleString("it-IT", { minimumFractionDigits: 4, maximumFractionDigits: 4 })} USD` : ""}</p>
      {comparison.saraUrl && <label>Sara · stesso copione
        <audio controls preload="metadata" src={comparison.saraUrl} style={{ display: "block", maxWidth: "100%" }}/>
      </label>}
      {comparison.assessment && <p>
        Valutazione audio automatica · {comparison.assessment.winner === "REALTIME" ? "OpenAI Realtime" : comparison.assessment.winner === "SARA" ? "Sara" : "Esito inconcludente"}.
        {comparison.assessment.note ? ` ${comparison.assessment.note}` : ""}
        {typeof comparison.assessment.costUsd === "number" ? ` Ascolto di prova ${comparison.assessment.costUsd.toLocaleString("it-IT", { maximumFractionDigits: 6 })} USD.` : ""}
      </p>}
    </div>}
  </figure>;
}
