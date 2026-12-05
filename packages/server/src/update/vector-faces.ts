const halves = (blob: Uint8Array) =>
  blob.byteOffset % 2 === 0
    ? new Float16Array(blob.buffer, blob.byteOffset, blob.byteLength / 2)
    : new Float16Array(blob.slice().buffer);

type Member = { readonly id: string; readonly vector: Float16Array };

const centroidOf = (members: readonly Member[], dimensions: number) => {
  const centroid = new Float64Array(dimensions);
  for (const { vector } of members)
    vector.forEach((value, d) => {
      centroid[d] = (centroid[d] ?? 0) + value / members.length;
    });
  return centroid;
};

const cosineDistance = (vector: Float16Array, centroid: Float64Array, centroidNorm: number) => {
  let dot = 0;
  let norm = 0;
  centroid.forEach((value, d) => {
    const component = vector[d] ?? 0;
    dot += component * value;
    norm += component * component;
  });
  return 1 - dot / (Math.sqrt(norm) * centroidNorm);
};

export const facesByCentroid = (
  ids: ReadonlyArray<string>,
  leaders: ReadonlyArray<string>,
  found: ReadonlyArray<{ readonly id: string; readonly embedding: Uint8Array }>,
) => {
  const vectors = new Map(found.map((row) => [row.id, halves(row.embedding)]));
  const groups = new Map<string, [Member, ...Member[]]>();
  ids.forEach((id, index) => {
    const vector = vectors.get(id);
    if (vector === undefined) return;
    const leader = leaders[index] ?? id;
    const members = groups.get(leader);
    if (members === undefined) groups.set(leader, [{ id, vector }]);
    else members.push({ id, vector });
  });
  return [...groups]
    .map(([leader, members]) => {
      const [first, ...rest] = members;
      const centroid = centroidOf(members, first.vector.length);
      const centroidNorm = Math.hypot(...centroid);
      const measured = (member: Member) => ({
        id: member.id,
        distance: cosineDistance(member.vector, centroid, centroidNorm),
      });
      const face = rest
        .map(measured)
        .reduce(
          (best, next) =>
            next.distance < best.distance || (next.distance === best.distance && next.id < best.id)
              ? next
              : best,
          measured(first),
        );
      return { leader, face: face.id };
    })
    .toSorted((left, right) =>
      left.leader < right.leader ? -1 : left.leader > right.leader ? 1 : 0,
    );
};
