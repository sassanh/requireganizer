import { UserFacingError } from "lib/errors";
import { addressOfBytes } from "storage";
import { imagesIn, type MessageImage, MOST_MESSAGE_IMAGES } from "workflow";

/**
 * The images this page holds, by the address thread messages name each by:
 * those the spec owner added to a message, which go to the host with the
 * message naming them, and those it read from the host to show.
 */
export class PageImages {
  private readonly held = new Map<string, MessageImage>();
  private readonly reading = new Map<string, Promise<MessageImage | null>>();

  constructor(private readonly request: (address: string) => Promise<MessageImage | null>) {}

  /** Hold an image, and return the address a message names it by. */
  add = (image: MessageImage): string => {
    const address = addressOfBytes(image.data);
    this.held.set(address, image);
    return address;
  };

  /** The image at an address, while this page holds it. */
  heldAt = (address: string): MessageImage | null => this.held.get(address) ?? null;

  /** The image at an address, read from the host once unless this page holds it; null for one the project does not keep. */
  read = (address: string): Promise<MessageImage | null> => {
    const held = this.held.get(address);
    if (held != null) return Promise.resolve(held);
    const under = this.reading.get(address);
    if (under != null) return under;
    const answer = this.request(address)
      .then((image) => {
        if (image != null) this.held.set(address, image);
        return image;
      })
      .finally(() => this.reading.delete(address));
    this.reading.set(address, answer);
    return answer;
  };

  /** Each image this page holds that the texts among an action's arguments name, as its base64 text; refused when they name more than a message takes. */
  namedIn(args: readonly unknown[]): string[] {
    const addresses = new Set(args.flatMap((argument) => (typeof argument === "string" ? imagesIn(argument).map(({ address }) => address) : [])));
    if (addresses.size > MOST_MESSAGE_IMAGES) throw new UserFacingError(`A message takes at most ${MOST_MESSAGE_IMAGES} images. Send the others in another message.`);
    return [...addresses].flatMap((address) => this.held.get(address)?.data ?? []);
  }
}
