export const RISK_PROFILES = Object.freeze({
  conservative: Object.freeze({
    label: '稳健',
    volatilityLimit: 0.16,
    drawdownLimit: -0.2,
    signalThreshold: 52,
  }),
  balanced: Object.freeze({
    label: '均衡',
    volatilityLimit: 0.25,
    drawdownLimit: -0.32,
    signalThreshold: 45,
  }),
  aggressive: Object.freeze({
    label: '进取',
    volatilityLimit: 0.38,
    drawdownLimit: -0.48,
    signalThreshold: 40,
  }),
});

export function getRiskProfile(value) {
  return RISK_PROFILES[value] || RISK_PROFILES.balanced;
}
