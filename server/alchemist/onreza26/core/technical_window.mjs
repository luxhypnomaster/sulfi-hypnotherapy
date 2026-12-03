const maxTechnicalWindowSeconds = 48 * 60 * 60;

export function technicalWindowOpen(until, now) {
 return Number.isSafeInteger(until) && until > now && until <= now + maxTechnicalWindowSeconds;
}
