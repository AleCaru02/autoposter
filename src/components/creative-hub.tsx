import { ArrowRight, BarChart3, CalendarDays, Clock3, FileCheck2, Settings2, ShieldCheck, WandSparkles, type LucideIcon } from "lucide-react";
import { NavLink } from "react-router-dom";

type CreativeHubProps = {
  profileName: string;
  publishedCount: number;
  reviewCount: number;
  scheduledCount: number;
  connectedCount: number;
  priority: { icon: LucideIcon; eyebrow: string; title: string; body: string; label: string; to: string };
};

/**
 * A profile-scoped operational overview, not a marketing demo.
 * Figures arrive from the existing dashboard's real read paths.
 * No fake Instagram preview, competitor claims or simulated analytics.
 */
export function CreativeHub({ profileName, publishedCount, reviewCount, scheduledCount, connectedCount, priority }: CreativeHubProps) {
  const PriorityIcon = priority.icon;

  return <div className="creator-hub-v2 studio-command">
    <section className="studio-command-hero" aria-labelledby="studio-heading">
      <div className="studio-command-intro">
        <p className="studio-command-eyebrow">STUDIO · {profileName}</p>
        <h1 id="studio-heading">I tuoi social, <em>sotto controllo.</em></h1>
        <div className="studio-command-actions">
          <NavLink className="studio-command-primary" to="/app/contenuti"><WandSparkles size={17} /> Piano editoriale <ArrowRight size={16} /></NavLink>
          <NavLink className="studio-command-secondary" to="/app/calendario"><CalendarDays size={17} /> Calendario</NavLink>
        </div>
        <div className="studio-command-safety"><ShieldCheck size={15} /> Pubblicazione subordinata a consenso e collegamenti social verificati</div>
      </div>
      <aside className="studio-command-next" aria-label="Prossima azione operativa">
        <p className="studio-command-next-kicker"><PriorityIcon size={16} /> {priority.eyebrow}</p>
        <h2>{priority.title}</h2>
        <p>{priority.body}</p>
        <NavLink to={priority.to}>{priority.label} <ArrowRight size={16} /></NavLink>
      </aside>
    </section>

    <nav className="studio-command-metrics" aria-label="Stato reale dell'attività">
      <NavLink to="/app/approvazioni"><FileCheck2 size={18}/><strong>{reviewCount}</strong><span>Da approvare</span></NavLink>
      <NavLink to="/app/calendario"><Clock3 size={18}/><strong>{scheduledCount}</strong><span>In calendario</span></NavLink>
      <NavLink to="/app/social"><ShieldCheck size={18}/><strong>{connectedCount}<small>/4</small></strong><span>Canali pronti</span></NavLink>
      <NavLink to="/app/analytics"><BarChart3 size={18}/><strong>{publishedCount}</strong><span>Pubblicati recenti</span></NavLink>
    </nav>

    <div className="studio-command-foot">
      <p>Le statistiche compaiono solo quando le piattaforme restituiscono dati reali. <NavLink to="/app/contenuti">Verifica i Reel nella sezione Contenuti.</NavLink></p>
      <NavLink to="/app/impostazioni"><Settings2 size={15}/> Apri budget AI <ArrowRight size={14}/></NavLink>
    </div>
  </div>;
}
