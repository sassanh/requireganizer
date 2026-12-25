import { UserFacingError } from "lib/errors";
import { type Address, addressOfFile, type FileBytes } from "storage";
import type { PageFiles } from "storage/persistence";
import { imagesIn, imageTypeOf } from "workflow";
import type { ThreadImages } from "workflow/ui";

import type { PageUploads } from "./pageUploads";

/** An image this page holds: its bytes, and where an element shows them from. */
interface HeldImage {
  blob: Blob;
  source: string;
}

/**
 * The images this page holds, by the address thread messages name each by:
 * those the spec owner added to a message, each uploaded to the open project
 * as it is added, and those read from the project to show.
 */
export class PageImages implements ThreadImages {
  private readonly held = new Map<Address, HeldImage>();
  /** The images being read, by project and address. */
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
   * Have the open project keep each image this page holds that the texts
   * among an action's arguments name; null when they name none.
   */
  uploadNamedIn(args: readonly unknown[]): Promise<void> | null {
    const named = new Set(args.flatMap((argument) => (typeof argument === "string" ? imagesIn(argument).map(({ address }) => address) : [])));
    const images = [...named].flatMap((address) => {
      const image = this.held.get(address);
      return image == null ? [] : [{ address, image }];
    });
    if (images.length === 0) return null;
    const projectId = this.openProject();
    return Promise.all(images.map(({ address, image }) => this.uploads.upload(projectId, address, image.blob))).then(
      () => undefined,
      (error: unknown) => {
        throw new UserFacingError("The images could not be uploaded, so the message was not sent. Try again, or reload the page.", error);
      },
    );
  }

  private hold(address: Address, bytes: FileBytes): HeldImage {
    const known = this.held.get(address);
    if (known != null) return known;
    const blob = new Blob([bytes], { type: imageTypeOf(bytes) ?? "" });
    const image = { blob, source: URL.createObjectURL(blob) };
    this.held.set(address, image);
    return image;
  }
}
