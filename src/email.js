export function participantEmailUrl(walkName, participants) {
  const subject = `[Bird Walk] ${walkName}`;
  const body = `${participants.length} participants:\r\n${participants.join(", ")}`;
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
