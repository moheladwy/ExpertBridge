import { apiSlice } from "./apiSlice";

/** The parts of a store, or of an RTK lifecycle API object, that the helpers need. */
export interface StoreApi {
	dispatch: (action: any) => any;
	getState: () => any;
}

const sessionApi = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		apiSession: builder.query<null, void>({ queryFn: () => ({ data: null }) }),
	}),
});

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
	const select = sessionApi.endpoints.apiSession.select(undefined);
	if (select(getState()).isUninitialized)
		dispatch(sessionApi.endpoints.apiSession.initiate(undefined, {
			subscriptionOptions: { refetchOnFocus: false, refetchOnReconnect: false },
		}));
	return select(getState()).requestId!;
};
