import { UserFacingError } from "lib/errors";
import { type Address, addressOfFile, type FileBytes } from "storage";
import type { PageFiles } from "storage/persistence";
import { filesIn, mediaTypeOf } from "workflow";
import type { ThreadFiles } from "workflow/ui";

import type { PageUploads } from "./pageUploads";

/** A file this page holds: its bytes, and where an element shows them from. */
interface HeldFile {
  blob: Blob;
  source: string;
}

/**
 * The files this page holds, by the address thread messages name each by:
 * those the spec owner added to a message, each uploaded to the open project
 * as it is added, and those read from the project to show.
 */
export class MessageFiles implements ThreadFiles {
  private readonly held = new Map<Address, HeldFile>();
  /** The files being read, by project and address. */
  private readonly reading = new Map<string, Promise<string | null>>();

  constructor(
    private readonly files: PageFiles,
    private readonly uploads: PageUploads,
    private readonly openProject: () => string,
  ) {}

  add = async (bytes: FileBytes): Promise<Address> => {
    const address = await addressOfFile(bytes);
    this.uploads.start(this.openProject(), address, this.hold(address, bytes).blob);
    return address;
  };

  sourceOf = (address: Address): string | null => this.held.get(address)?.source ?? null;

  read = (address: Address): Promise<string | null> => {
    const held = this.sourceOf(address);
    if (held != null) return Promise.resolve(held);
    const projectId = this.openProject();
    const place = `${projectId}/${address}`;
    const under = this.reading.get(place);
    if (under != null) return under;
    const answer = this.files
      .read(projectId, address)
      .then((bytes) => (bytes == null ? null : this.hold(address, bytes).source))
      .finally(() => this.reading.delete(place));
    this.reading.set(place, answer);
    return answer;
  };

  /**
   * Have the open project keep each file this page holds that the texts
   * among an action's arguments name; null when they name none.
   */
  uploadNamedIn(args: readonly unknown[]): Promise<void> | null {
    const named = new Set(args.flatMap((argument) => (typeof argument === "string" ? filesIn(argument).map(({ address }) => address) : [])));
    const files = [...named].flatMap((address) => {
      const file = this.held.get(address);
      return file == null ? [] : [{ address, file }];
    });
    if (files.length === 0) return null;
    const projectId = this.openProject();
    return Promise.all(files.map(({ address, file }) => this.uploads.upload(projectId, address, file.blob))).then(
      () => undefined,
      (error: unknown) => {
        throw new UserFacingError("The attachments could not be uploaded, so the message was not sent. Try again, or reload the page.", error);
      },
    );
  }

  private hold(address: Address, bytes: FileBytes): HeldFile {
    const known = this.held.get(address);
    if (known != null) return known;
    const blob = new Blob([bytes], { type: mediaTypeOf(bytes) });
    const file = { blob, source: URL.createObjectURL(blob) };
    this.held.set(address, file);
    return file;
  }
}
