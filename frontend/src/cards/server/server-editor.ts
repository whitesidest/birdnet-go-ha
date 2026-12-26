/** The server card's visual editor (architecture.md §15.5, §16.6). */
import type { ServerCardConfig } from "../../types/contract";
import type { HaFormSchema } from "../../types/ha";
import { defineElement } from "../../util/dom";
import { BirdnetGoBaseEditor } from "../base-editor";
import { SERVER_DEFAULTS } from "./server-card";

export class BirdnetGoServerCardEditor extends BirdnetGoBaseEditor<ServerCardConfig> {
  protected readonly cardKey = "server";

  protected override defaults(): Partial<ServerCardConfig> {
    return { ...SERVER_DEFAULTS };
  }

  protected override cardSchema(): HaFormSchema[] {
    return [
      { name: "show_resources", selector: { boolean: {} } },
      { name: "show_details", selector: { boolean: {} } },
    ];
  }
}

defineElement("birdnet-go-server-card-editor", BirdnetGoServerCardEditor);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-server-card-editor": BirdnetGoServerCardEditor;
  }
}
