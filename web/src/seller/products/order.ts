export function orderByPosition<Item extends { sortOrder: number; id: number }>(items: readonly Item[]) {
  return [...items].sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id);
}

export function swapIds(items: readonly { id: number }[], first: number, second: number) {
  return items.map(({ id }) => id === first ? second : id === second ? first : id);
}