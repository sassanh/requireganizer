import { observable, runInAction } from "mobx";

import type { Address } from "storage";
import type { PageFiles } from "storage/persistence";
import type { ThreadUploads, UploadState } from "workflow/ui";

/** An upload of a file to a project: under way, done or failed. */
interface Upload {
  file: Blob;
  done: Promise<void>;
  startedAt: number;
}

/** How long an upload counts, well within the day a project keeps a file no message names. */
const UPLOAD_COUNTS_MS = 12 * 60 * 60 * 1000;

const placeOf = (projectId: string, address: Address): string => `${projectId}/${address}`;

/** The uploads of files this page's messages name, of any type, each to a project. */
export class PageUploads implements ThreadUploads {
  /** The last upload of each file to each project, by both. */
  private readonly uploads = new Map<string, Upload>();
  /** Where each upload stands that is under way or failed, by the same. */
  private readonly states = observable.map<string, UploadState>({}, { deep: false });

  constructor(
    private readonly files: PageFiles,
    private readonly openProject: () => string | null,
  ) {}

  stateOf = (address: Address): UploadState | null => {
    const projectId = this.openProject();
    return projectId == null ? null : (this.states.get(placeOf(projectId, address)) ?? null);
  };

  retry = (address: Address): void => {
    const projectId = this.openProject();
    const failed = projectId == null ? null : this.uploads.get(placeOf(projectId, address));
    if (projectId != null && failed != null) this.start(projectId, address, failed.file);
  };

  /** Upload a file without waiting for it: sending the message that names it does, and tries again after a failure. */
  start(projectId: string, address: Address, file: Blob): void {
    this.upload(projectId, address, file).catch((error: unknown) => console.error("A file could not be uploaded.", error));
  }

  /** Have a project keep a file: resolves once it does, at once for one lately uploaded to it. */
  upload(projectId: string, address: Address, file: Blob): Promise<void> {
    const place = placeOf(projectId, address);
    const last = this.uploads.get(place);
    if (last != null && this.states.get(place) !== "failed" && Date.now() - last.startedAt < UPLOAD_COUNTS_MS) return last.done;
    const show = (state: UploadState | null) =>
      runInAction(() => {
        if (this.uploads.get(place) !== upload) return;
        if (state == null) this.states.delete(place);
        else this.states.set(place, state);
      });
    const upload: Upload = {
      file,
      startedAt: Date.now(),
      done: file
        .arrayBuffer()
        .then((buffer) => this.files.write(projectId, address, new Uint8Array(buffer), (sent) => show({ sent })))
        .then(
          () => show(null),
          (error: unknown) => {
            show("failed");
            throw error;
          },
        ),
    };
    this.uploads.set(place, upload);
    show({ sent: 0 });
    return upload.done;
  }
}
