import type { OnboardingEventName, OnboardingProperties } from '../../shared/onboarding'

/**
 * Records one onboarding milestone in the local log. Telemetry must never be
 * able to break the flow it measures: a missing bridge, a rejected payload or
 * a failed write is swallowed, and no prompt, answer or path is ever passed.
 */
export const recordOnboardingEvent = (
  eventName: OnboardingEventName,
  properties?: OnboardingProperties,
): void => {
  const desk = window.desk
  if (typeof desk?.recordOnboardingEvent !== 'function') return
  try {
    void desk
      .recordOnboardingEvent({ eventName, ...(properties ? { properties } : {}) })
      .catch(() => {})
  } catch {
    // The bridge itself is gone; the onboarding flow still continues.
  }
}
