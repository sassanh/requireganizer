"use client";

import { observer } from "mobx-react-lite";
import { useEffect } from "react";

import InModule from "components/InModule";
import { requestPlace } from "lib/placeRequests";
import type { Store } from "store";
import { type Thread, threadPlace } from "workflow";
import { ThreadView } from "workflow/ui";

import type { ThreadPlace } from "../record";
import { type CascadesPageValue, useCascades } from "./context";

/** Go to where a thread is, open there, with the focus on one of its messages when `messageId` names one, else on its last. */
export function openThread({ scopeStore }: Pick<CascadesPageValue, "scopeStore">, place: ThreadPlace & { messageId?: string | null }): void {
  const thread = scopeStore(place.scopeId)?.threads.find(({ id }) => id === place.threadId);
  if (thread == null) return;
  const index = place.messageId == null ? thread.messages.length - 1 : thread.messages.findIndex(({ id }) => id === place.messageId);
  requestPlace({ scopeId: place.scopeId, register: thread.register, unitId: threadPlace(thread) }, { leavePreview: true, message: { threadId: thread.id, index } });
}

/**
 * A thread opened over the page away from where it is, at `anchor`, with a
 * way to go there. Whoever renders it holds that it is open, and outlives
 * what it was opened from, such as a row or a chip that goes once something
 * is done in the thread; it closes once the thread itself is gone.
 */
const ThreadOverPage = observer(function ThreadOverPage({ scopeId, threadId, anchor, title, onClose }: ThreadPlace & { anchor: HTMLElement; title: (thread: Thread, store: Store) => string; onClose: () => void }) {
  const cascades = useCascades();
  const store = cascades.scopeStore(scopeId);
  const thread = store?.threads.find(({ id }) => id === threadId);
  const gone = thread == null;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (store == null || thread == null) return null;
  return (
    <InModule store={store} scopeId={scopeId}>
      <ThreadView
        register={thread.register}
        place={threadPlace(thread)}
        form="overlay"
        anchor={anchor}
        editable
        autoFocus
        focusMessage={null}
        onMessageFocused={() => {}}
        onShow={() => {}}
        title={title(thread, store)}
        onGoTo={() => openThread(cascades, { scopeId, threadId })}
        onClose={onClose}
      />
    </InModule>
  );
});

export default ThreadOverPage;
