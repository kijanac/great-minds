const halves = (blob: Uint8Array) =>
  blob.byteOffset % 2 === 0
    ? new Float16Array(blob.buffer, blob.byteOffset, blob.byteLength / 2)
    : new Float16Array(blob.slice().buffer);

export const facesByCentroid = (
  ids: ReadonlyArray<string>,
  leaders: ReadonlyArray<string>,
  found: ReadonlyArray<{ readonly id: string; readonly embedding: Uint8Array }>,
) => {
  const vectors = new Map(found.map((row) => [row.id, halves(row.embedding)]));
  const groups = new Map<string, string[]>();
  ids.forEach((id, index) => {
    if (!vectors.has(id)) return;
    const leader = leaders[index] ?? id;
    const members = groups.get(leader);
    if (members === undefined) groups.set(leader, [id]);
    else members.push(id);
  });
  return [...groups]
    .map(([leader, members]) => {
      const dimensions = vectors.get(members[0]!)!.length;
      const centroid = new Float64Array(dimensions);
      for (const id of members) {
        const vector = vectors.get(id)!;
        for (let d = 0; d < dimensions; d++) centroid[d]! += vector[d]! / members.length;
      }
      const centroidNorm = Math.hypot(...centroid);
      const distance = (id: string) => {
        const vector = vectors.get(id)!;
        let dot = 0;
        let norm = 0;
        for (let d = 0; d < dimensions; d++) {
          dot += vector[d]! * centroid[d]!;
          norm += vector[d]! * vector[d]!;
        }
        return 1 - dot / (Math.sqrt(norm) * centroidNorm);
      };
      const face = members
        .map((id) => ({ id, distance: distance(id) }))
        .toSorted(
          (left, right) =>
            left.distance - right.distance ||
            (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
        )[0]!;
      return { leader, face: face.id };
    })
    .toSorted((left, right) =>
      left.leader < right.leader ? -1 : left.leader > right.leader ? 1 : 0,
    );
};
