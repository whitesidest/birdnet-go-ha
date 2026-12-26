/**
 * The species dialog (architecture.md §18.2), opened by any card:
 *
 *   showSpeciesDialog(this, { entryId, scientificName });
 *
 * Placeholder from F1 with the final signature, so other cards can call it
 * before F3 lands. It does nothing yet.
 */
import type { EntryId } from "../../types/contract";

export interface SpeciesDialogParams {
  entryId: EntryId | undefined;
  scientificName: string;
}

export function showSpeciesDialog(_element: HTMLElement, _params: SpeciesDialogParams): void {
  // Implemented by F3.
}
