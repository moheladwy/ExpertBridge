// React does not await event handlers. Start the action immediately so that
// preventDefault() and other event-time work run before the first await.
export function asyncEvent<Args extends unknown[]>(
  action: (...args: Args) => Promise<void>,
  onError: (error: unknown) => void = (error) => {
    reportError(error);
  },
): (...args: Args) => void {
  return (...args) => {
    void action(...args).catch(onError);
  };
}
