import { autorun, computed, type IComputedValue, type IEqualsComparer, type IReactionDisposer, transaction } from "mobx";
import { addDisposer, type IAnyStateTreeNode } from "mobx-state-tree";

/**
 * The views of one owner, such as a scope or a project: derivations cached
 * between reads. Each view, once a read of it succeeds, is kept observed, so
 * it recomputes when what it read changes and stays cached between
 * unobserved reads too (an action's, the server's): a view read once per
 * row and once per register costs one derivation per change, not one per
 * read. The views live as long as their owner: once it ends them, none
 * observes anything, and nothing they read holds on to the owner.
 */
export class OwnedViews {
  /** What keeps each view read so far observed, and how to forget the view once it is no longer kept. */
  private readonly keepers: { keeper: IReactionDisposer; forget: () => void }[] = [];

  /** A derivation per key. */
  keyedView<Key, Value>(derive: (key: Key) => Value, equals?: IEqualsComparer<Value>): (key: Key) => Value {
    const views = new Map<Key, IComputedValue<Value>>();
    return (key) => {
      const view = views.get(key);
      if (view != null) return view.get();
      return this.firstRead(computed(() => derive(key), { equals }), (kept) => views.set(key, kept), () => views.delete(key));
    };
  }

  /** A derivation without a key. */
  cachedView<Value>(derive: () => Value, equals?: IEqualsComparer<Value>): () => Value {
    let view: IComputedValue<Value> | null = null;
    return () => (view == null ? this.firstRead(computed(derive, { equals }), (kept) => (view = kept), () => (view = null)) : view.get());
  }

  /** End every view: each stops observing what it read. */
  end(): void {
    this.endSince(0);
  }

  /** Where the views read so far end, for `endSince`. */
  mark(): number {
    return this.keepers.length;
  }

  /** End the views first read since `mark`: each stops observing what it read, and a later read derives it again. */
  endSince(mark: number): void {
    for (const { keeper, forget } of this.keepers.splice(mark)) {
      keeper();
      forget();
    }
  }

  /** Read a view for the first time; once the read succeeds, keep the view observed and give it to `hold`, so later reads take it. */
  private firstRead<Value>(view: IComputedValue<Value>, hold: (kept: IComputedValue<Value>) => void, forget: () => void): Value {
    return transaction(() => {
      const value = view.get();
      this.keepers.push({ keeper: autorun(() => view.get()), forget });
      hold(view);
      return value;
    });
  }
}

/** The views of each node of a state tree that has any, one set for the node. */
const nodeViews = new WeakMap<IAnyStateTreeNode, OwnedViews>();

/** Views owned by a node of a state tree, which end when the node dies; one set for the node, whoever asks. */
export function viewsOf(node: IAnyStateTreeNode): OwnedViews {
  const known = nodeViews.get(node);
  if (known != null) return known;
  const views = new OwnedViews();
  nodeViews.set(node, views);
  addDisposer(node, () => views.end());
  return views;
}
