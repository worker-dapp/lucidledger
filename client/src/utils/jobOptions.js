// Choices for a "which job?" dropdown, as [id, label], newest posting first. Each posting is its
// own choice, so ones that share a title also show when they were posted.
export function jobOptionsFrom(jobs) {
  const byId = new Map(jobs.filter(Boolean).map((job) => [job.id, job]));
  const list = [...byId.values()].sort((a, b) => b.id - a.id);

  const title = (job) => job.title || `Job ${job.id}`;
  const posted = (job) => `posted ${new Date(job.created_at).toLocaleDateString()}`;
  const isRepeated = (value, labelOf) => list.filter((job) => labelOf(job) === value).length > 1;
  const titleAndDate = (job) => `${title(job)}, ${posted(job)}`;

  return list.map((job) => {
    if (!isRepeated(title(job), title)) return [job.id, title(job)];
    // Posted twice on the same day: the number tells them apart.
    const number = isRepeated(titleAndDate(job), titleAndDate) ? `, no. ${job.id}` : "";
    return [job.id, `${title(job)} (${posted(job)}${number})`];
  });
}
