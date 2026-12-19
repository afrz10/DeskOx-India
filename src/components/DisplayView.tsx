import React, { useEffect, useState } from 'react';

interface DisplayPrefs {
  mode: 'extended' | 'mirror';
  resolution: string;
  refreshRate: 60 | 90 | 120;
  quality: string;
  orientation: string;
}

const PREFS_KEY = 'deskox-display-prefs-v1';

const DEFAULTS: DisplayPrefs = {
  mode: 'extended',
  resolution: '2400 × 1080 (Native 20:9)',
  refreshRate: 120,
  quality: 'Balanced · H.265 (45 Mbps)',
  orientation: 'Landscape',
};

function loadPrefs(): DisplayPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULTS;
    return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<DisplayPrefs>) };
  } catch {
    return DEFAULTS;
  }
}

export function DisplayView({ onGoDevices }: { onGoDevices: () => void }) {
  const [prefs, setPrefs] = useState<DisplayPrefs>(() => loadPrefs());
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage error
    }
  }, [prefs]);

  const update = <K extends keyof DisplayPrefs>(key: K, value: DisplayPrefs[K]) => {
    setPrefs((prev) => ({ ...prev, [key]: value }));
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1200);
  };

  return (
    <div className="flex flex-col gap-gutter-xl">
      {/* Header + Controls */}
      <section className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <h1 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Display configuration
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Save preferred output parameters for Windows virtual monitor projection.
          </p>
        </div>

        <div className="flex items-center gap-gutter-sm">
          {savedNotice && (
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Saved locally
            </span>
          )}
          <button
            type="button"
            onClick={onGoDevices}
            className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-surface-container-lowest dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container-highest transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">smartphone</span>
            <span className="font-label text-label-lg">Manage Devices</span>
          </button>
        </div>
      </section>

      {/* Honest Milestone 2 notice */}
      <div className="px-gutter-md py-gutter-sm rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/60 dark:border-dark-outline-variant/60 flex items-center gap-gutter-sm">
        <span className="material-symbols-outlined text-[18px] text-light-on-surface-variant dark:text-dark-on-surface-variant" aria-hidden="true">
          info
        </span>
        <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
          Virtual display driver capture and H.265/H.264 video streaming are scheduled for Milestone 2. Preferences saved here persist for the next milestone.
        </span>
      </div>

      {/* Mode Selector: Extended Display vs Screen Mirroring */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-gutter-lg items-stretch">
        <button
          type="button"
          onClick={() => update('mode', 'extended')}
          className={`h-full p-gutter-xl rounded-lg text-left flex flex-col gap-gutter-sm transition-colors duration-state-change ease-state-change ${
            prefs.mode === 'extended'
              ? 'bg-light-primary-container/40 dark:bg-dark-primary-container/40 border-2 border-light-primary dark:border-dark-primary'
              : 'bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 border border-light-outline-variant/60 dark:border-dark-outline-variant/60 hover:border-light-primary dark:hover:border-dark-primary'
          }`}
        >
          <div className="flex items-center justify-between w-full">
            <span
              className={`material-symbols-outlined text-[24px] ${
                prefs.mode === 'extended'
                  ? 'text-light-primary dark:text-dark-primary'
                  : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
              }`}
              aria-hidden="true"
            >
              view_column
            </span>
            {prefs.mode === 'extended' && (
              <span className="font-label text-label-sm px-gutter-sm py-0.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary">
                Selected
              </span>
            )}
          </div>
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Extended Display
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Use your phone as an independent second monitor for timelines, chat, or reference docs.
          </p>
        </button>

        <button
          type="button"
          onClick={() => update('mode', 'mirror')}
          className={`h-full p-gutter-xl rounded-lg text-left flex flex-col gap-gutter-sm transition-colors duration-state-change ease-state-change ${
            prefs.mode === 'mirror'
              ? 'bg-light-primary-container/40 dark:bg-dark-primary-container/40 border-2 border-light-primary dark:border-dark-primary'
              : 'bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 border border-light-outline-variant/60 dark:border-dark-outline-variant/60 hover:border-light-primary dark:hover:border-dark-primary'
          }`}
        >
          <div className="flex items-center justify-between w-full">
            <span
              className={`material-symbols-outlined text-[24px] ${
                prefs.mode === 'mirror'
                  ? 'text-light-primary dark:text-dark-primary'
                  : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
              }`}
              aria-hidden="true"
            >
              content_copy
            </span>
            {prefs.mode === 'mirror' && (
              <span className="font-label text-label-sm px-gutter-sm py-0.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary">
                Selected
              </span>
            )}
          </div>
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Screen Mirroring
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Duplicate your Windows primary desktop onto your phone with touch-input pass-through.
          </p>
        </button>
      </section>

      {/* Display Parameters */}
      <section>
        <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-lg">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Output parameters
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-lg">
            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                Resolution
              </span>
              <select
                value={prefs.resolution}
                onChange={(e) => update('resolution', e.target.value)}
                className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-md text-light-on-surface dark:text-dark-on-surface"
              >
                <option>2400 × 1080 (Native 20:9)</option>
                <option>1920 × 1080 (16:9 Full HD)</option>
                <option>1600 × 720 (Low Bandwidth)</option>
              </select>
            </label>

            <div className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                Refresh rate
              </span>
              <div className="grid grid-cols-3 gap-gutter-xs p-1 rounded bg-light-surface-container dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50">
                {([60, 90, 120] as const).map((rate) => {
                  const active = prefs.refreshRate === rate;
                  return (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => update('refreshRate', rate)}
                      className={`py-gutter-xs rounded-sm font-label text-label-lg tabular-nums transition-colors ${
                        active
                          ? 'bg-light-surface-container-lowest dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface shadow-sm'
                          : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface'
                      }`}
                    >
                      {rate} Hz
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                Stream quality
              </span>
              <select
                value={prefs.quality}
                onChange={(e) => update('quality', e.target.value)}
                className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-md text-light-on-surface dark:text-dark-on-surface"
              >
                <option>Balanced · H.265 (45 Mbps)</option>
                <option>Sharp Text · H.265 (80 Mbps)</option>
                <option>Ultra Low Latency · H.264 (30 Mbps)</option>
              </select>
            </label>

            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                Display orientation
              </span>
              <select
                value={prefs.orientation}
                onChange={(e) => update('orientation', e.target.value)}
                className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-md text-light-on-surface dark:text-dark-on-surface"
              >
                <option>Landscape</option>
                <option>Portrait</option>
                <option>Landscape (Flipped)</option>
              </select>
            </label>
          </div>
        </article>
      </section>
    </div>
  );
}
