import type { ThunkDispatch, UnknownAction } from "@reduxjs/toolkit";
import { apiSlice } from "./apiSlice";

/** The parts of a store, or of an RTK lifecycle API object, that the helpers need. */
export interface StoreApi {
	dispatch: ThunkDispatch<unknown, unknown, UnknownAction>;
	getState: () => unknown;
}

const sessionApi = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		apiSession: builder.query<null, undefined>({ queryFn: () => ({ data: null }) }),
	}),
});

const selectSession = sessionApi.endpoints.apiSession.select(undefined);
type SessionRootState = Parameters<typeof selectSession>[0];

/**
 * A store-level generation that changes on every `resetApiState`.
 *
 * `resetApiState` aborts running requests and ends every cache lifecycle, but it cannot reach code that has
 * already passed an `await`. Such code captures `sessionToken(api)` before its first `await`, then re-checks
 * `sessionToken(api) === token` after every `await` and before every cache write or `initiate`.
 *
 * The token is the request id of a sentinel query that never sends HTTP and is never unsubscribed. Its
 * subscription pins `refetchOnFocus` and `refetchOnReconnect` to false (an explicit false beats the API
 * config), so a focus or online event can never roll the token and cancel pending work.
 */
export const sessionToken = ({ dispatch, getState }: StoreApi): string => {
	const select = () => selectSession(getState() as SessionRootState);
	if (select().isUninitialized)
		void dispatch(sessionApi.endpoints.apiSession.initiate(undefined, {
			subscriptionOptions: { refetchOnFocus: false, refetchOnReconnect: false },
		}));
	// initiate() marks the entry pending, with its request id, synchronously.
	const { requestId } = select();
	if (requestId === undefined) throw new Error("The API session sentinel did not start.");
	return requestId;
};
