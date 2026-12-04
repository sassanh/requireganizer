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
  /** What keeps each view read so far observed. */
  private readonly keepers: IReactionDisposer[] = [];

  /** A derivation per key. */
  keyedView<Key, Value>(derive: (key: Key) => Value, equals?: IEqualsComparer<Value>): (key: Key) => Value {
    const views = new Map<Key, IComputedValue<Value>>();
    return (key) => {
      const view = views.get(key);
      if (view != null) return view.get();
      return this.firstRead(computed(() => derive(key), { equals }), (kept) => views.set(key, kept));
    };
  }

  /** A derivation without a key. */
  cachedView<Value>(derive: () => Value): () => Value {
    let view: IComputedValue<Value> | null = null;
    return () => (view == null ? this.firstRead(computed(derive), (kept) => (view = kept)) : view.get());
  }

  /** End every view: each stops observing what it read. */
  end(): void {
    for (const keeper of this.keepers.splice(0)) keeper();
  }

  /** Read a view for the first time; once the read succeeds, keep the view observed and give it to `hold`, so later reads take it. */
  private firstRead<Value>(view: IComputedValue<Value>, hold: (kept: IComputedValue<Value>) => void): Value {
    return transaction(() => {
      const value = view.get();
      this.keepers.push(autorun(() => view.get()));
      hold(view);
      return value;
    });
  }
}

/** Views owned by a node of a state tree, which end when the node dies. */
export function viewsOf(node: IAnyStateTreeNode): OwnedViews {
  const views = new OwnedViews();
  addDisposer(node, () => views.end());
  return views;
}
