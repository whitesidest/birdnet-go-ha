/** Layout of the sources card: the tile grid and the compact rows. */
import { css } from "lit";

export const sourcesStyles = css`
  /* ---- Tiles ------------------------------------------------------------
     Hairlines, not boxes: every tile draws a line on its start and top
     edge, and the lines on the outer edge of the grid are clipped away. */
  .tiles {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    margin: -8px;
    padding: 0;
    overflow: hidden;
    list-style: none;
  }
  .tile {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--bn-gap-s);
    min-width: 0;
    padding: 8px;
  }
  .tile::before,
  .tile::after {
    content: "";
    position: absolute;
    background: var(--bn-rule);
    pointer-events: none;
  }
  .tile::before {
    inset-block: 0;
    inset-inline-start: -1px;
    width: 1px;
  }
  .tile::after {
    inset-inline: 0;
    top: -1px;
    height: 1px;
  }

  /* Two columns; an odd last tile takes the whole row. */
  @container bn (min-width: 460px) {
    .tiles {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .tile:last-child:nth-child(odd) {
      grid-column: 1 / -1;
    }
  }
  /* Three columns, counted in sixths so 4 makes 2 + 2 and 5 makes 3 + 2. */
  @container bn (min-width: 700px) {
    .tiles {
      grid-template-columns: repeat(6, minmax(0, 1fr));
    }
    .tile,
    .tile:last-child:nth-child(odd) {
      grid-column: span 2;
    }
    .tiles[data-count="1"] .tile {
      grid-column: 1 / -1;
    }
    .tiles[data-count="2"] .tile,
    .tiles[data-count="4"] .tile,
    .tiles[data-count="5"] .tile:nth-child(n + 4) {
      grid-column: span 3;
    }
  }

  .name {
    margin: 0;
    font-size: 16px;
    line-height: 22px;
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  /* The whole tile or row is the target of its source's button. */
  .open {
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    text-align: start;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .open::after {
    content: "";
    position: absolute;
    inset: 2px;
    border-radius: 8px;
  }
  .open:hover::after {
    background: color-mix(in oklab, var(--bn-accent) 8%, transparent);
  }
  .open:focus-visible {
    outline: none;
  }
  .open:focus-visible::after {
    outline: 2px solid var(--bn-accent);
    outline-offset: -2px;
  }

  .species {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    min-height: 44px;
    padding: 2px 4px;
    margin-inline: -4px;
    border: none;
    border-radius: 8px;
    background: none;
    color: var(--bn-text);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .species:hover {
    background: var(--bn-accent-wash);
  }
  .species bn-species-image {
    flex: none;
    width: 32px;
  }
  .species bn-species-name {
    flex: 1;
    min-width: 0;
  }
  .species bn-confidence {
    flex: none;
    align-self: flex-end;
    font-size: 14px;
    line-height: 20px;
  }

  .foot {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: auto;
    min-width: 0;
    font-size: 14px;
    line-height: 20px;
  }
  .hearing {
    overflow-wrap: anywhere;
  }
  /* The figure is a peak level out of 100: the caption says what it is. */
  .level {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .level-cap {
    color: var(--bn-text-2);
    font-size: 12px;
    line-height: 16px;
  }
  .today {
    color: var(--bn-text-2);
    font-size: 12px;
    line-height: 16px;
  }

  /* ---- Compact: one row per source ------------------------------------- */
  .rows {
    display: grid;
    grid-template-columns: fit-content(30%) minmax(0, 1fr) auto minmax(64px, auto);
    column-gap: 16px;
    margin: -6px -8px;
    padding: 0;
    list-style: none;
  }
  .rows[data-levels="off"] {
    grid-template-columns: fit-content(30%) minmax(0, 1fr) auto;
  }
  .row {
    position: relative;
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
    min-height: 52px;
    padding: 4px 8px;
  }
  .row + .row {
    border-top: 1px solid var(--bn-rule);
  }
  .row .name {
    min-width: 0;
  }
  .row .what {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    font-size: 14px;
    line-height: 20px;
  }
  .row .species {
    gap: 8px;
  }
  .row .hearing {
    color: var(--bn-text-2);
    font-size: 12px;
    line-height: 16px;
  }
  .row .when {
    min-width: 0;
  }
  .row .meter {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    min-width: 64px;
  }
  .row .meter-note.muted {
    color: var(--bn-text-2);
    font-size: 12px;
    line-height: 16px;
  }

  /* ---- Medium: the meter drops under the time -------------------------- */
  @container bn (max-width: 559px) {
    .rows,
    .rows[data-levels="off"] {
      grid-template-columns: fit-content(30%) minmax(0, 1fr) fit-content(32%);
      column-gap: 12px;
    }
    .row {
      grid-template-rows: auto auto;
      align-content: center;
    }
    .row .name,
    .row .what {
      grid-row: 1 / span 2;
    }
    .row .name {
      grid-column: 1;
    }
    .row .what {
      grid-column: 2;
    }
    .row .when {
      grid-column: 3;
      grid-row: 1;
    }
    .row .meter {
      grid-column: 3;
      grid-row: 2;
    }
    .row[data-levels="off"] .when {
      grid-row: 1 / span 2;
    }
  }

  /* ---- Narrow: name and time, then species, then a 2 px line ----------- */
  @container bn (max-width: 339px) {
    .rows,
    .rows[data-levels="off"] {
      grid-template-columns: minmax(0, 1fr) fit-content(55%);
    }
    .row {
      grid-template-rows: none;
    }
    .row .name,
    .row .when,
    .row[data-levels="off"] .when {
      grid-row: 1;
    }
    .row .when {
      grid-column: 2;
    }
    .row .what {
      grid-column: 1 / -1;
      grid-row: 2;
    }
    .row .meter {
      grid-column: 1 / -1;
      grid-row: 3;
      --bn-meter-height: 2px;
    }
  }

  /* Browsers without subgrid: fixed columns keep the rows aligned. */
  @supports not (grid-template-columns: subgrid) {
    .row {
      grid-template-columns: minmax(0, 25%) minmax(0, 1fr) minmax(0, 25%) 64px;
      column-gap: 12px;
    }
    @container bn (max-width: 559px) {
      .row {
        grid-template-columns: minmax(0, 25%) minmax(0, 1fr) minmax(0, 30%);
      }
    }
    @container bn (max-width: 339px) {
      .row {
        grid-template-columns: minmax(0, 1fr) minmax(0, 50%);
      }
    }
  }

  /* ---- Guest and skeleton ---------------------------------------------- */
  .sk-thumb {
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: var(--bn-radius-image);
  }
  .sk-line {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .sk-line .bn-block:not(.sk-thumb) {
    flex: 1;
    max-width: 60%;
  }
  .sk-meter {
    height: 6px;
    margin-block: 7px;
  }
`;
