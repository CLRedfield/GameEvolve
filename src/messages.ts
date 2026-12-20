// New requests may include a pasted design brief or stack trace. Steering
// and queued messages share a tighter bound because 32 can be in one run.
export const requestLimit = 8000
export const steeringLimit = 2000
export const combinedLimit = requestLimit * 2 + 1
