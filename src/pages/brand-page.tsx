import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, RefreshCw } from "lucide-react";
import { neonClient } from "../lib/neon-client";
import { authenticatedApiToken } from "../lib/auth-token";
import { runFullWebsiteScan } from "../lib/full-website-scan";
import { useAutoSaveDraft } from "../lib/use-autosave-draft";
import { useProfiles } from "../features/profiles/profile-context";
import { PersonalBrandSourcesPanel } from "../components/personal-brand-sources-panel";
import { PersonalBrandVisualIdentityPanel } from "../components/personal-brand-visual-identity-panel";
import { composeEditorialBrief, splitEditorialBrief, type EditorialRules } from "../../api/_lib/editorial-preferences";

type BrandRow = {
  profile_id: string;
  description: string | null;
  business_model: string | null;
  location: string | null;
  service_area: string | null;
  target_audience: unknown;
  tone_of_voice: unknown;
  visual_identity: unknown;
  services: unknown;
  differentiators: unknown;
  value_propositions: unknown;
  goals: unknown;
  user_context: string | null;
};
type BrandDraft = {
  profileId: string;
  name: string;
  description: string;
  businessModel: string;
  location: string;
  serviceArea: string;
  website: string;
  industry: string;
  target: string;
  targetSegments: string[];
  tone: string;
  toneTraits: string[];
  goals: string[];
  detectedGoals: string[];
  services: string[];
  differentiators: string[];
  valuePropositions: string[];
  colors: string[];
  fonts: string[];
  logoUrl: string;
  logoAssetId: string;
  brandKitApproved: boolean;
  visualSummary: string;
  userContext: string;
  editorialRules: EditorialRules;
};

const editorialFields: Array<{ key: keyof EditorialRules; label: string; placeholder: string }> = [
  { key: "postVoice", label: "Punto di vista e tono", placeholder: "Es. racconto in prima persona le decisioni e le prove che ho fatto" },
  { key: "contentPillars", label: "Temi ricorrenti", placeholder: "Es. sviluppo di un progetto, scelte di design, errori corretti" },
  { key: "excludedTopics", label: "Da tenere fuori da tutti i post", placeholder: "Es. lavoro attuale, dettagli personali, nomi dei clienti" },
  { key: "voiceAndPrivacy", label: "Stile e riservatezza", placeholder: "Es. frasi semplici, casi verificabili, esempi senza nomi" },
];

const editorialChannels: typeof editorialFields = [
  { key: "linkedInTopics", label: "LinkedIn", placeholder: "Es. racconti professionali e decisioni dietro un progetto" },
  { key: "linkedInExclusionsAndOtherChannels", label: "Da tenere fuori da LinkedIn", placeholder: "Es. offerte e aggiornamenti quotidiani" },
  { key: "instagramTopics", label: "Instagram", placeholder: "Es. dimostrazioni visive e dietro le quinte" },
  { key: "facebookTopics", label: "Facebook", placeholder: "Es. aggiornamenti e conversazioni con la comunità" },
  { key: "googleBusinessTopics", label: "Google Business Profile", placeholder: "Es. informazioni utili sulla sede e sui servizi locali" },
];

const STANDARD_GOALS = ["Più richieste", "Più prenotazioni", "Notorietà locale", "Educare il pubblico", "Fiducia nel brand", "Traffico al sito"];

function summary(value: unknown) {
  return value && typeof value === "object" && "summary" in (value as Record<string, unknown>) ? String((value as Record<string, unknown>).summary ?? "") : "";
}
function stringList(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
function nestedList(value: unknown, key: string) {
  return value && typeof value === "object" && Array.isArray((value as Record<string, unknown>)[key]) ? ((value as Record<string, unknown>)[key] as unknown[]).filter((item): item is string => typeof item === "string") : [];
}
function listFromText(value: string) {
  return [...new Set(value.split(/\n|,/).map((item) => item.trim()).filter(Boolean))];
}
function concreteColors(values: string[]) {
  return values.filter((value) => {
    const normalized = value.trim().toLowerCase();
    return Boolean(normalized)
      && !/(?:var|calc|min|max|clamp)\(|--/.test(normalized)
      && !/^#(?:0000|00000000)$/.test(normalized);
  });
}

function cachedDetectedGoals(metadata: unknown) {
  if (!metadata || typeof metadata !== "object") return [];
  const cached = (metadata as Record<string, unknown>).cached_result;
  if (!cached || typeof cached !== "object") return [];
  const response = (cached as Record<string, unknown>).response;
  if (!response || typeof response !== "object") return [];
  const analysis = (response as Record<string, unknown>).analysis;
  if (!analysis || typeof analysis !== "object") return [];
  return stringList((analysis as Record<string, unknown>).goals);
}

function professionalBrandSummary(value: string) {
  const sentences = value
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .filter((sentence) => !/(?:indizi tecnici|palette|\bfont\b|\blogo\b|\bcss\b|immagini|non è possibile attribuire uno stile visivo)/i.test(sentence));
  return sentences.join(" ").trim();
}

export function BrandPage() {
  const { profiles, selectedProfile, reload, updateProfile } = useProfiles();
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [logoAssets, setLogoAssets] = useState<Array<{id:string;name:string;mime_type:string|null}>>([]);
  const loadVersion = useRef(0);
  const activeProfileId = useRef<string | null>(null);
  activeProfileId.current = selectedProfile?.id ?? null;

  const save = useCallback(async (draft: BrandDraft) => {
    const profileId = draft.profileId;
    const userContext = composeEditorialBrief(draft.userContext, draft.editorialRules);
    if (userContext.length > 5000) throw new Error("Il brief e le regole dei post possono contenere fino a 5.000 caratteri in tutto.");
    await updateProfile(profileId, {
      name: draft.name,
      website_url: draft.website,
      industry: draft.industry,
    });
    const current = await neonClient.from("brand_profiles").select("profile_id,visual_identity").eq("profile_id", profileId).maybeSingle();
    if (current.error) throw new Error("Salvataggio del brand non riuscito. Riprova.");
    const existingVisualIdentity = current.data?.visual_identity && typeof current.data.visual_identity === "object"
      ? current.data.visual_identity as Record<string, unknown>
      : {};
    const payload = {
      profile_id: profileId,
      description: draft.description.trim() || null,
      business_model: draft.businessModel.trim() || null,
      location: draft.location.trim() || null,
      service_area: draft.serviceArea.trim() || null,
      target_audience: { summary: draft.target.trim(), segments: draft.targetSegments },
      tone_of_voice: { summary: draft.tone.trim(), traits: draft.toneTraits },
      goals: draft.goals,
      services: draft.services,
      differentiators: draft.differentiators,
      value_propositions: draft.valuePropositions,
      user_context: userContext || null,
      visual_identity: {
        ...existingVisualIdentity,
        detectedGoals: draft.detectedGoals,
        observedColors: concreteColors(listFromText(draft.colors.join("\n"))),
        observedFonts: listFromText(draft.fonts.join("\n")).slice(0, 6),
        logoUrl: /^https:\/\//i.test(draft.logoUrl.trim()) ? draft.logoUrl.trim() : null,
        logoAssetId: /^[0-9a-f-]{36}$/i.test(draft.logoAssetId) ? draft.logoAssetId : null,
        brandKitApproved: draft.brandKitApproved,
        brandKitApprovedAt: draft.brandKitApproved ? (existingVisualIdentity.brandKitApprovedAt ?? new Date().toISOString()) : null,
        summary: draft.visualSummary,
      },
      updated_at: new Date().toISOString(),
    };
    const write = current.data
      ? await neonClient.from("brand_profiles").update(payload).eq("profile_id", profileId).select("profile_id")
      : await neonClient.from("brand_profiles").insert(payload).select("profile_id");
    if (write.error) throw new Error("Salvataggio del brand non riuscito. Riprova.");
  }, [updateProfile]);

  const autosave = useAutoSaveDraft<BrandDraft>(save, 500);

  const load = useCallback(async () => {
    const profile = selectedProfile;
    if (!profile || profile.id !== activeProfileId.current) return;
    const version = ++loadVersion.current;
    setLoading(true); setPageError(null);
    const result = await neonClient.from("brand_profiles").select("profile_id,description,business_model,location,service_area,target_audience,tone_of_voice,visual_identity,services,differentiators,value_propositions,goals,user_context").eq("profile_id", profile.id).maybeSingle();
    if (version !== loadVersion.current || profile.id !== activeProfileId.current) return;
    if (result.error) { setLoading(false); setPageError("Impossibile caricare il brand. Riprova."); return; }
    const row = result.data as BrandRow | null;
    const availableAssets = await neonClient.from("assets").select("id,name,mime_type").eq("profile_id",profile.id).eq("kind","IMAGE").in("mime_type",["image/png","image/jpeg"]).order("created_at",{ascending:false}).limit(60);
    const visual = row?.visual_identity && typeof row.visual_identity === "object" ? row.visual_identity as Record<string, unknown> : {};
    const activeGoals = stringList(row?.goals);
    let detectedGoals = stringList(visual.detectedGoals);
    if (!detectedGoals.length) {
      const usage = await neonClient.from("capability_usage_events")
        .select("metadata")
        .eq("profile_id", profile.id)
        .eq("capability_key", "brand.analyze")
        .eq("state", "COMMITTED")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!usage.error) detectedGoals = cachedDetectedGoals(usage.data?.metadata);
    }
    if (!detectedGoals.length) detectedGoals = activeGoals.filter((goal) => !STANDARD_GOALS.includes(goal));
    if (version !== loadVersion.current || profile.id !== activeProfileId.current) return;
    const brief = splitEditorialBrief(row?.user_context);
    setLogoAssets(availableAssets.error ? [] : (availableAssets.data ?? []) as Array<{id:string;name:string;mime_type:string|null}>);
    autosave.replaceDraft({
      profileId: profile.id,
      name: profile.name,
      description: row?.description ?? "",
      businessModel: row?.business_model ?? "",
      location: row?.location ?? "",
      serviceArea: row?.service_area ?? "",
      website: profile.website_url ?? "",
      industry: profile.industry ?? "",
      target: summary(row?.target_audience),
      targetSegments: nestedList(row?.target_audience, "segments"),
      tone: summary(row?.tone_of_voice),
      toneTraits: nestedList(row?.tone_of_voice, "traits"),
      goals: activeGoals,
      detectedGoals,
      services: stringList(row?.services),
      differentiators: stringList(row?.differentiators),
      valuePropositions: stringList(row?.value_propositions),
      colors: Array.isArray(visual.observedColors) ? concreteColors(visual.observedColors.filter((item): item is string => typeof item === "string")) : [],
      fonts: Array.isArray(visual.observedFonts) ? visual.observedFonts.filter((value): value is string => typeof value === "string").slice(0,6) : [],
      logoUrl: typeof visual.logoUrl === "string" ? visual.logoUrl : "",
      logoAssetId: typeof visual.logoAssetId === "string" ? visual.logoAssetId : "",
      brandKitApproved: visual.brandKitApproved === true,
      visualSummary: typeof visual.summary === "string" ? visual.summary : "",
      userContext: brief.general,
      editorialRules: brief.rules,
    });
    setLoading(false);
  }, [selectedProfile?.id]);

  useEffect(() => { void load(); }, [load]);

  async function jwt() {
    return authenticatedApiToken();
  }

  async function analyzeWebsite() {
    const profileId = selectedProfile?.id;
    if (!profileId || analyzing || !autosave.draft?.website.trim()) return;
    setAnalyzing(true); setPageError(null);
    try {
      await autosave.flush();
      const scanBody = await runFullWebsiteScan({ profileId, getToken: jwt, forceNew: true });

      let analysisCompleted = false;
      for (let attempt = 0; attempt < 2 && !analysisCompleted; attempt += 1) {
        const analysisToken = await jwt();
        const analysisResponse = await fetch("/api/onboarding-analyze", {
          method: "POST",
          headers: { authorization: `Bearer ${analysisToken}`, "content-type": "application/json" },
          body: JSON.stringify({ profileId, visualHints: scanBody.visualHints }),
        });
        const body = await analysisResponse.json().catch(() => ({})) as { error?: string; detail?: string };
        if (analysisResponse.ok) {
          analysisCompleted = true;
          break;
        }
        if (attempt === 0 && (analysisResponse.status === 401 || body.error === "AUTH_REQUIRED")) continue;
        throw new Error("Analisi brand non riuscita. Riprova tra poco.");
      }
      if (!analysisCompleted) throw new Error("Analisi brand non riuscita. Riprova tra poco.");
      await reload();
      await load();
    } catch (reason) {
      setPageError(reason instanceof Error ? reason.message : "Analisi non riuscita.");
    } finally { setAnalyzing(false); }
  }

  const draft = autosave.draft;
  const primaryGoals = useMemo(() => STANDARD_GOALS, []);
  const specificGoals = useMemo(() => draft?.detectedGoals ?? [], [draft?.detectedGoals]);
  const visibleBrandSummary = professionalBrandSummary(draft?.visualSummary ?? "");
  if (!selectedProfile) return null;
  if (loading || draft?.profileId !== selectedProfile.id) return <div className="page-content"><section className="panel">{pageError ?? "Caricamento…"}</section></div>;

  const patch = <K extends keyof BrandDraft>(field: K, value: BrandDraft[K]) => autosave.setDraft((current) => ({ ...current, [field]: value, brandKitApproved: field === "brandKitApproved" ? Boolean(value) : ["colors","fonts","logoUrl","logoAssetId","visualSummary","name"].includes(field) ? false : current.brandKitApproved }));
  const toggleGoal = (goal: string) => patch("goals", draft.goals.includes(goal) ? draft.goals.filter((item) => item !== goal) : [...draft.goals, goal]);
  const contextSaveLabel = autosave.status === "SAVING" ? "Salvataggio…" : autosave.status === "WAITING" ? "Da salvare" : autosave.status === "ERROR" ? "Errore di salvataggio" : "Salvato";
  const contextSaveClass = autosave.status === "ERROR" ? "error" : autosave.status === "SAVING" ? "saving" : autosave.status === "WAITING" ? "waiting" : "saved";

  const personal = selectedProfile.profile_type === "PERSONAL_BRAND";
  const palette = concreteColors(listFromText(draft.colors.join("\n")));
  const briefLength = composeEditorialBrief(draft.userContext, draft.editorialRules).length;
  const renderEditorialField = ({ key, label, placeholder }: (typeof editorialFields)[number]) => <label key={key} className="brand-editorial-field">
    <span>{label}</span>
    <textarea rows={3} maxLength={5000} value={draft.editorialRules[key] ?? ""} placeholder={placeholder}
      onChange={(event) => {
        const value = event.target.value;
        autosave.setDraft((current) => ({ ...current, editorialRules: { ...current.editorialRules, [key]: value } }));
      }} onBlur={() => void autosave.flush().catch(() => undefined)} />
  </label>;
  const editorialProfile = <section className="panel brand-context-panel"><div className="panel-heading"><div><h2>{personal ? "Chi sei e cosa vuoi raccontare" : "Informazioni aggiuntive"}</h2><p>{personal ? "Raccogli esperienze, progetti, tono, temi per ogni canale e dettagli da tenere privati." : "Aggiungi dettagli non presenti sul sito che vuoi associare a questa attività."}</p></div></div>
      <label className="brand-context-field"><span>{personal ? "Progetti ed esperienze da raccontare" : "Fatti e dettagli dell’attività"}</span><textarea rows={personal ? 9 : 6} maxLength={5000} aria-describedby="brand-context-helper" value={draft.userContext} placeholder="Es. servizi particolari, aree servite, modalità di lavoro, punti di forza o informazioni che non compaiono sul sito..." onChange={(event) => patch("userContext", event.target.value)} onBlur={() => void autosave.flush().catch(() => undefined)} /></label>
      <fieldset className="brand-editorial-rules"><legend>Regole dei post</legend><div className="brand-editorial-grid">{editorialFields.map(renderEditorialField)}</div></fieldset>
      <details className="brand-editorial-rules">
        <summary>Regole per canale social</summary><div className="brand-editorial-grid">{editorialChannels.map(renderEditorialField)}</div>
      </details>
      <div className="brand-context-meta" id="brand-context-helper"><div><p>Non inserire password, chiavi API o dati sensibili.</p><span>{briefLength}/5000</span></div><div className={`autosave-mini ${contextSaveClass}`} role="status" aria-live="polite"><span>Salvataggio automatico</span><strong>{contextSaveLabel}</strong></div></div>
    </section>;

  return <div className="page-content"><header className="page-header"><div><p className="eyebrow">Brand · {draft.name}</p><h1>{personal ? "Il tuo personal brand" : "Identità dell’attività"}</h1><p>Il sistema usa il sito come base e mantiene i dati associati a questa attività.</p></div><div className="header-actions">{draft.website.trim() && <button className="compact-action" type="button" disabled={analyzing} onClick={() => void analyzeWebsite()}><RefreshCw size={15} className={analyzing ? "spin" : ""} /> {analyzing ? "Aggiornamento in corso…" : "Aggiorna dal sito"}</button>}</div></header>{(pageError || autosave.error) && <p className="form-error">{pageError || autosave.error}</p>}
    <section className="panel brand-intelligence"><div className="panel-heading"><div><h2>Identità rilevata dal sito</h2><p>Dati ricavati dal sito e associati a questa attività.</p></div></div>{draft.colors.length > 0 && <div className="brand-colors">{draft.colors.slice(0, 8).map((color) => <span key={color} title={color} style={{ background: color }} />)}</div>}{visibleBrandSummary && <p className="brand-summary">{visibleBrandSummary}</p>}<div className="insight-groups">{draft.toneTraits.length > 0 && <div><small>Tono</small><div className="insight-chips">{draft.toneTraits.map((item) => <span key={item}>{item}</span>)}</div></div>}{draft.targetSegments.length > 0 && <div><small>Pubblico</small><ul className="brand-insight-list">{draft.targetSegments.map((item) => <li key={item}>{item}</li>)}</ul></div>}{draft.services.length > 0 && <div><small>Servizi</small><ul className="brand-insight-list brand-insight-list-services">{draft.services.map((item) => <li key={item}>{item}</li>)}</ul></div>}</div></section>
    {personal && editorialProfile}
    <section className="panel brand-kit-panel">
      <div className="panel-heading"><div><h2>Brand Kit per post e caroselli</h2><p>Controlla identità rilevata e scegli il logo originale. Non confermare se i dati sono sbagliati.</p></div></div>
      <div className="brand-edit-grid">
        <label className="full"><span>Logo rilevato dal sito (HTTPS)</span><input type="url" value={draft.logoUrl} placeholder="https://azienda.it/logo.png" onChange={(event) => patch("logoUrl",event.target.value)} /></label>
        {draft.logoUrl && /^https:\/\//i.test(draft.logoUrl) && <div className="full"><img src={draft.logoUrl} alt="Anteprima logo rilevato dal sito" style={{maxWidth:160,maxHeight:84,objectFit:"contain"}} referrerPolicy="no-referrer" /></div>}
        <label className="full"><span>Logo ufficiale da Libreria immagini</span><select value={draft.logoAssetId} onChange={(event)=>patch("logoAssetId",event.target.value)}>
          <option value="">Solo nome del brand</option>
          {logoAssets.map(asset=><option key={asset.id} value={asset.id}>{asset.name}</option>)}
        </select></label>
        <p className="field-help full">Per applicare il logo esatto ai nuovi visual, carica prima un PNG o JPEG nella Libreria e selezionalo qui. Un URL rilevato non è un logo confermato.</p>
        <label><span>Font del brand (uno per riga)</span><textarea rows={3} value={draft.fonts.join("\n")} onChange={(event)=>patch("fonts", event.target.value.split("\n"))}/></label>
        <label><span>Colori ufficiali (uno per riga)</span><textarea rows={3} value={draft.colors.join("\n")} onChange={(event)=>patch("colors", event.target.value.split("\n"))}/></label>
        <div className="full brand-colors">{palette.slice(0,4).map((color,index)=><span key={index} title={color} style={{backgroundColor:color}}/>)}</div>
        <div className="full brand-kit-confirm"><button className="compact-action" type="button" disabled={autosave.status==="SAVING" || palette.length < 2} onClick={()=>{patch("brandKitApproved",true);}}>
          <Check size={15}/> {draft.brandKitApproved?"Identità confermata":"Conferma Brand Kit"}
        </button><p className="field-help">{draft.brandKitApproved?"Brand Kit confermato. Le modifiche future richiederanno nuova conferma.":"Conferma almeno due colori verificati. Il font originale sarà usato soltanto quando disponibile per il rendering; altrimenti si utilizza un sostituto."}</p></div>
      </div>
    </section>
    {!personal && editorialProfile}
    {selectedProfile.profile_type === "PERSONAL_BRAND" && <><PersonalBrandVisualIdentityPanel profileId={selectedProfile.id} /><PersonalBrandSourcesPanel personalBrandProfileId={selectedProfile.id} profiles={profiles} /></>}
    <section className="panel brand-goals-panel"><h2>Obiettivi</h2><p className="section-hint">Seleziona gli obiettivi principali e, se serve, disattiva quelli specifici rilevati dal sito.</p>
      <div className="brand-goal-section"><small>Obiettivi principali</small><div className="goal-options">{primaryGoals.map((goal) => <button className={`goal-chip ${draft.goals.includes(goal) ? "selected" : ""}`} type="button" key={goal} aria-pressed={draft.goals.includes(goal)} onClick={() => toggleGoal(goal)}>{goal}</button>)}</div></div>
      {specificGoals.length > 0 && <div className="brand-goal-section"><small>Obiettivi specifici rilevati</small><div className="specific-goals-list">{specificGoals.map((goal) => <button className="specific-goal-row" type="button" key={goal} aria-pressed={draft.goals.includes(goal)} onClick={() => toggleGoal(goal)}><span>{goal}</span><strong>{draft.goals.includes(goal) ? "Attivo" : "Disattivato"}</strong></button>)}</div></div>}
    </section>
    <details className="panel editable-details"><summary>Modifica dati attività e brand</summary><div className="details-grid" onBlurCapture={() => void autosave.flush().catch(() => undefined)}>
      <section className="brand-edit-group"><div className="brand-edit-heading"><h3>Dati attività</h3><p>Informazioni generali associate a questo profilo.</p></div><div className="brand-edit-grid">
        <label>Nome attività<input value={draft.name} onChange={(event) => patch("name", event.target.value)} /></label><label>Settore<input value={draft.industry} onChange={(event) => patch("industry", event.target.value)} /></label>
        <label className="full">Sito web<input type="url" value={draft.website} onChange={(event) => patch("website", event.target.value)} /></label><label>Località<input value={draft.location} onChange={(event) => patch("location", event.target.value)} /></label><label>Area servita<input value={draft.serviceArea} onChange={(event) => patch("serviceArea", event.target.value)} /></label>
        <label className="full">Descrizione<textarea rows={4} value={draft.description} onChange={(event) => patch("description", event.target.value)} /></label><label className="full">Modello di business<textarea rows={3} value={draft.businessModel} onChange={(event) => patch("businessModel", event.target.value)} /></label>
      </div></section>
      <section className="brand-edit-group"><div className="brand-edit-heading"><h3>Pubblico e posizionamento</h3><p>Target, tono, servizi e motivi per cui scegliere questa attività.</p></div><div className="brand-edit-grid">
        <label className="full">Target<textarea rows={3} value={draft.target} onChange={(event) => patch("target", event.target.value)} /></label><label className="full">Segmenti del pubblico <span className="field-help">Uno per riga</span><textarea rows={4} value={draft.targetSegments.join("\n")} onChange={(event) => patch("targetSegments", listFromText(event.target.value))} /></label>
        <label className="full">Tono di voce<textarea rows={3} value={draft.tone} onChange={(event) => patch("tone", event.target.value)} /></label><label className="full">Caratteristiche del tono <span className="field-help">Una per riga</span><textarea rows={4} value={draft.toneTraits.join("\n")} onChange={(event) => patch("toneTraits", listFromText(event.target.value))} /></label>
        <label className="full">Servizi <span className="field-help">Uno per riga</span><textarea rows={5} value={draft.services.join("\n")} onChange={(event) => patch("services", listFromText(event.target.value))} /></label><label className="full">Punti di forza <span className="field-help">Uno per riga</span><textarea rows={4} value={draft.differentiators.join("\n")} onChange={(event) => patch("differentiators", listFromText(event.target.value))} /></label>
        <label className="full">Proposte di valore <span className="field-help">Una per riga</span><textarea rows={4} value={draft.valuePropositions.join("\n")} onChange={(event) => patch("valuePropositions", listFromText(event.target.value))} /></label>
      </div></section>
      <section className="brand-edit-group"><div className="brand-edit-heading"><h3>Identità visiva</h3><p>Usa solo elementi realmente confermati per questa attività.</p></div><div className="brand-edit-grid">
        <label className="full">Stile visivo<textarea rows={3} value={draft.visualSummary} onChange={(event) => patch("visualSummary", event.target.value)} /></label>
        <label className="full">Colori del brand <span className="field-help">Codici colore separati da virgola o uno per riga</span><textarea rows={3} value={draft.colors.join("\n")} onChange={(event) => patch("colors", event.target.value.split("\n"))} /></label>
      </div></section>
      <div className="form-actions"><span className="save-state" role="status" aria-live="polite">{autosave.status === "SAVING" ? "Salvataggio…" : autosave.status === "WAITING" ? "Modifiche da salvare" : autosave.status === "SAVED" ? "Modifiche salvate" : ""}</span><button className="compact-action save-action" type="button" disabled={autosave.status === "SAVING"} onClick={() => void autosave.flush().catch(() => undefined)}><Check size={15} /> Salva modifiche</button></div>
    </div></details>
  </div>;
}
