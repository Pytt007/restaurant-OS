"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { useI18n } from "@/lib/i18n";
import { useRef, useState, type KeyboardEvent } from "react";
import { CalendarCheckIcon, ForkKnifeIcon, GridIcon } from "./LandingIcons";

type PreviewTabId = "dashboard" | "bookings" | "room";

const PREVIEW_TABS: readonly {
  readonly id: PreviewTabId;
  readonly fr: string;
  readonly en: string;
}[] = [
  { id: "dashboard", fr: "Tableau de bord", en: "Dashboard" },
  { id: "bookings", fr: "Réservations", en: "Bookings" },
  { id: "room", fr: "Salle & tables", en: "Floor & tables" },
];

const DEMO_WEEK_BARS = [
  { fr: "Lun", en: "Mon", pct: 29, hot: false },
  { fr: "Mar", en: "Tue", pct: 39, hot: false },
  { fr: "Mer", en: "Wed", pct: 32, hot: false },
  { fr: "Jeu", en: "Thu", pct: 57, hot: false },
  { fr: "Ven", en: "Fri", pct: 86, hot: true },
  { fr: "Sam", en: "Sat", pct: 100, hot: true },
  { fr: "Dim", en: "Sun", pct: 64, hot: false },
] as const;

const DEMO_BOOKINGS = [
  { name: "Camille D.", time: "19:00", covers: 2, table: "T02", fr: "Confirmée", en: "Confirmed", pending: false },
  { name: "Alex M.", time: "19:30", covers: 4, table: "T04", fr: "Confirmée", en: "Confirmed", pending: false },
  { name: "Samira B.", time: "20:00", covers: 3, table: "T06", fr: "Confirmée", en: "Confirmed", pending: false },
  { name: "Thomas L.", time: "20:15", covers: 2, table: "T01", fr: "En attente", en: "Pending", pending: true },
] as const;

const DEMO_ROOM_TABLES = [
  { label: "T01", fr: "2 places · libre", en: "2 seats · free", occupied: false },
  { label: "T02", fr: "2 places · réservée", en: "2 seats · booked", occupied: true },
  { label: "T03", fr: "4 places · libre", en: "4 seats · free", occupied: false },
  { label: "T04", fr: "4 places · réservée", en: "4 seats · booked", occupied: true },
  { label: "T05", fr: "2 places · libre", en: "2 seats · free", occupied: false },
  { label: "T06", fr: "4 places · réservée", en: "4 seats · booked", occupied: true },
  { label: "T07", fr: "6 places · libre", en: "6 seats · free", occupied: false },
  { label: "T08", fr: "4 places · libre", en: "4 seats · free", occupied: false },
] as const;

export function LandingInteractivePreview() {
  const { tr, isEn } = useI18n();
  const [activeTab, setActiveTab] = useState<PreviewTabId>("dashboard");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleTabKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>) {
    let targetIndex: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      targetIndex = (index + 1) % PREVIEW_TABS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      targetIndex = (index + PREVIEW_TABS.length - 1) % PREVIEW_TABS.length;
    } else if (event.key === "Home") {
      targetIndex = 0;
    } else if (event.key === "End") {
      targetIndex = PREVIEW_TABS.length - 1;
    }
    if (targetIndex !== undefined) {
      event.preventDefault();
      const targetTab = PREVIEW_TABS[targetIndex]!;
      setActiveTab(targetTab.id);
      tabRefs.current[targetIndex]?.focus();
    }
  }

  return (
    <section
      className="ros-demo"
      id="apercu"
      aria-label={tr("Aperçu interactif du tableau de bord", "Interactive dashboard preview")}
      data-ros-reveal=""
    >
      <div className="ros-demo-heading">
        <a
          className="ros-brand"
          href="#accueil"
          aria-label={tr("DJI'DÈDI, retour en haut", "DJI'DÈDI, back to top")}
        >
          <BrandLogo variant="full" tone="light" height={22} />
        </a>
        <span className="ros-demo-label">
          <span className="ros-dot" />
          {tr("Votre prochain service commence ici", "Your next service starts here")}
        </span>
      </div>

      <div className="ros-demo-app">
        <div
          className="ros-demo-sidebar"
          role="tablist"
          aria-label={tr("Vues d'aperçu du tableau de bord", "Dashboard preview views")}
        >
          <p>{tr("VOTRE ESPACE", "YOUR WORKSPACE")}</p>
          {PREVIEW_TABS.map((tab, index) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                type="button"
                id={`landing-tab-${tab.id}`}
                role="tab"
                aria-selected={selected}
                aria-controls={`landing-pane-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                className="ros-demo-tab"
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(index, e)}
              >
                {tab.id === "dashboard" ? (
                  <GridIcon className="h-4 w-4" />
                ) : tab.id === "bookings" ? (
                  <CalendarCheckIcon className="h-4 w-4" />
                ) : (
                  <ForkKnifeIcon className="h-4 w-4" />
                )}
                {isEn ? tab.en : tab.fr}
              </button>
            );
          })}
          <div className="ros-demo-sidebar-note">
            {isEn ? (
              <>
                The art of hosting.
                <br />
                Effortless operations.
              </>
            ) : (
              <>
                L&apos;art de recevoir.
                <br />
                La simplicité de gérer.
              </>
            )}
          </div>
        </div>

        <div className="ros-demo-main">
          {activeTab === "dashboard" ? (
            <div
              key="dashboard"
              id="landing-pane-dashboard"
              role="tabpanel"
              aria-labelledby="landing-tab-dashboard"
              tabIndex={0}
              className="ros-anim-panel-swap"
            >
              <div className="ros-demo-title">
                <div>
                  <h3>{tr("Un beau service se prépare.", "A smooth service ahead.")}</h3>
                  <p>
                    {tr(
                      "Voici un exemple de vue d'ensemble de votre restaurant.",
                      "Sample live overview of your restaurant operations.",
                    )}
                  </p>
                </div>
                <span className="ros-demo-pill">{tr("Service du soir", "Dinner service")}</span>
              </div>

              <div className="ros-demo-kpis">
                <div className="ros-demo-kpi">
                  <span>{tr("Réservations", "Bookings")}</span>
                  <strong>24</strong>
                  <small>{tr("Pour le prochain service", "For upcoming service")}</small>
                </div>
                <div className="ros-demo-kpi">
                  <span>{tr("Couverts attendus", "Expected covers")}</span>
                  <strong>68</strong>
                  <small>{tr("Allocation contrôlée", "Verified allocation")}</small>
                </div>
                <div className="ros-demo-kpi">
                  <span>{tr("Occupation prévue", "Projected occupancy")}</span>
                  <strong>85%</strong>
                  <small>{tr("Basée sur la capacité active", "Based on active capacity")}</small>
                </div>
              </div>

              <div className="ros-demo-chart-row">
                <div className="ros-demo-card">
                  <h4>{tr("Les réservations de la semaine", "Weekly bookings")}</h4>
                  <div
                    className="ros-demo-bars"
                    role="img"
                    aria-label={tr(
                      "Exemple illustratif de réservations hebdomadaires",
                      "Illustrative weekly bookings chart",
                    )}
                  >
                    {DEMO_WEEK_BARS.map((bar, idx) => (
                      <div
                        key={bar.fr}
                        className={`ros-demo-bar ros-anim-bar-grow ${bar.hot ? "hot" : ""}`}
                        style={{
                          height: `${bar.pct}%`,
                          animationDelay: `${idx * 35}ms`,
                        }}
                      >
                        <span>{isEn ? bar.en : bar.fr}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="ros-demo-card">
                  <h4>{tr("Les prochaines arrivées", "Upcoming arrivals")}</h4>
                  {DEMO_BOOKINGS.slice(0, 3).map((item) => (
                    <div key={item.name} className="ros-demo-booking">
                      <span>
                        <strong>{item.name}</strong>
                        <br />
                        <small>
                          {item.time} · {item.covers} {tr("personnes", "guests")}
                        </small>
                      </span>
                      <span className="ros-demo-status">{isEn ? item.en : item.fr}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          {activeTab === "bookings" ? (
            <div
              key="bookings"
              id="landing-pane-bookings"
              role="tabpanel"
              aria-labelledby="landing-tab-bookings"
              tabIndex={0}
              className="ros-anim-panel-swap"
            >
              <div className="ros-demo-title">
                <div>
                  <h3>{tr("Vos prochaines réservations", "Your upcoming bookings")}</h3>
                  <p>
                    {tr(
                      "Confirmation automatique ou validation manuelle avec suivi par table.",
                      "Instant confirmation or manual approval with table assignment.",
                    )}
                  </p>
                </div>
                <span className="ros-demo-pill">{tr("Exemple de service", "Sample service")}</span>
              </div>
              <div className="ros-demo-table-wrap">
                <table className="ros-demo-table">
                  <thead>
                    <tr>
                      <th scope="col">{tr("Client", "Guest")}</th>
                      <th scope="col">{tr("Arrivée", "Arrival")}</th>
                      <th scope="col">{tr("Couverts", "Guests")}</th>
                      <th scope="col">{tr("Table", "Table")}</th>
                      <th scope="col">{tr("Statut", "Status")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {DEMO_BOOKINGS.map((b) => (
                      <tr key={b.name}>
                        <td>{b.name}</td>
                        <td>{b.time}</td>
                        <td>{b.covers}</td>
                        <td>{b.table}</td>
                        <td>
                          <span className={`ros-demo-status ${b.pending ? "pending" : ""}`}>
                            {isEn ? b.en : b.fr}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {activeTab === "room" ? (
            <div
              key="room"
              id="landing-pane-room"
              role="tabpanel"
              aria-labelledby="landing-tab-room"
              tabIndex={0}
              className="ros-anim-panel-swap"
            >
              <div className="ros-demo-title">
                <div>
                  <h3>{tr("Une salle, en un coup d'œil.", "Your floor at a glance.")}</h3>
                  <p>
                    {tr(
                      "Vue liste dès Starter, multi-zones et plan de salle 2D en Pro et Premium.",
                      "List view from Starter, multi-zone and 2D floor plan in Pro & Premium.",
                    )}
                  </p>
                </div>
                <span className="ros-demo-pill">{tr("Salle principale", "Main dining room")}</span>
              </div>
              <div className="ros-demo-room-plan">
                {DEMO_ROOM_TABLES.map((t) => (
                  <div
                    key={t.label}
                    className={`ros-demo-room-table ${t.occupied ? "occupied" : ""}`}
                  >
                    {t.label}
                    <small>{isEn ? t.en : t.fr}</small>
                  </div>
                ))}
              </div>
              <div className="ros-demo-legend">
                <span>{tr("Table réservée", "Booked table")}</span>
                <span>{tr("Table disponible", "Available table")}</span>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <p className="ros-demo-caption">
        {tr(
          "Aperçu interactif d'interface · Données fictives présentées à titre d'illustration.",
          "Interactive interface preview · Illustrative sample data.",
        )}
      </p>
    </section>
  );
}
