/**
 * The species dialog (architecture.md §18.2), opened by any card:
 *
 *   showSpeciesDialog(this, { entryId, scientificName });
 *
 * Inside Home Assistant the dialog goes through Home Assistant's dialog
 * manager (the `show-dialog` event), which gives it `hass` and handles the
 * browser's back button. Outside Home Assistant (the demo page, tests) it is
 * attached to the document directly and uses a native `<dialog>`.
 */
import type { EntryId } from "../../types/contract";
import type { HomeAssistant } from "../../types/ha";
import { fireEvent } from "../../util/dom";
import { SPECIES_DIALOG_TAG, type BirdnetGoSpeciesDialog } from "./species-dialog";

export interface SpeciesDialogParams {
  entryId: EntryId | undefined;
  scientificName: string;
}

/** What the dialog element receives: the public params plus the opener's `hass`. */
export interface SpeciesDialogInit extends SpeciesDialogParams {
  hass?: HomeAssistant;
}

function inHomeAssistant(): boolean {
  return typeof document !== "undefined" && document.querySelector("home-assistant") !== null;
}

export function showSpeciesDialog(element: HTMLElement, params: SpeciesDialogParams): void {
  const hass = (element as HTMLElement & { hass?: HomeAssistant }).hass;
  const init: SpeciesDialogInit = { ...params, hass };
  if (inHomeAssistant()) {
    fireEvent(element, "show-dialog", {
      dialogTag: SPECIES_DIALOG_TAG,
      dialogImport: () => Promise.resolve(),
      dialogParams: init,
    });
    return;
  }
  // No dialog manager: one standalone dialog at a time.
  document.querySelectorAll(SPECIES_DIALOG_TAG).forEach((el) => el.remove());
  const dialog = document.createElement(SPECIES_DIALOG_TAG) as BirdnetGoSpeciesDialog;
  dialog.standalone = true;
  if (hass) dialog.hass = hass;
  document.body.append(dialog);
  void dialog.showDialog(init);
}
