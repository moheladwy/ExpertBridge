import {
	Auth,
	AuthError,
	CustomParameters,
	UserCredential,
} from "firebase/auth";
import {
	AppUser,
	CreateUserError,
	UpdateUserRequest,
	UserFormData,
} from "../features/users/types";
import { useSignInWithGoogle } from "@/lib/firebase/useSignInWithPopup";
import { useUpdateUserMutation } from "../features/users/usersSlice";
import { useCallback, useEffect, useState } from "react";
import useCreateUserWithEmailAndPassword from "@/lib/firebase/EmailAuth/useCreateUserWithEmailAndPassword";

export type GoogleCallback = (
	scopes?: string[],
	customOAuthParameters?: CustomParameters
) => Promise<UserCredential | undefined>;

export type EmailCallback = (
	email: string,
	password: string,
	user: UserFormData
) => Promise<UserCredential | undefined>;

export type CreateUserWithGoogleHook = [
	GoogleCallback,
	EmailCallback,
	UserCredential | undefined,
	AppUser | undefined,
	boolean, // loading
	AuthError | undefined,
	CreateUserError, // createUserError from the rtkq hook
	boolean, // createUserSuccess
];

export type AuthType = "email" | "google";

export const useCreateUser = (auth: Auth): CreateUserWithGoogleHook => {

	const [signInWithGoogle, googleUser, googleLoading, googleError] =
		useSignInWithGoogle(auth);

	// Email/Password Sign-Up Hook
	const [registerWithEmailAndPassword, emailUser, emailLoading, emailError] =
		useCreateUserWithEmailAndPassword(auth, {
			sendEmailVerification: true,
		});

	const [createAppUser, result] = useUpdateUserMutation();
	const {
		isLoading: createUserLoading,
		isError: createUserError,
		error: backendError,
		isSuccess: createUserSuccess,
		data: createdUser,
	} = result;

	const [createUserErrorMessage, setCreateUserErrorMessage] =
		useState<CreateUserError>();
	const [userInfo, setUserInfo] = useState<UserFormData>();

	const createWithEmail = useCallback(
		async (email: string, passowrd: string, userInfo: UserFormData) => {
			setUserInfo(userInfo);

			return await registerWithEmailAndPassword(email, passowrd);
		},
		[registerWithEmailAndPassword]
	);

	const create = useCallback(
		async (user: UpdateUserRequest) => {
			const token = await (emailUser || googleUser)?.user.getIdToken();
			await createAppUser({
				...user,
				token,
			});
		},
		[createAppUser, emailUser, googleUser]
	);

	useEffect(() => {
		if (emailUser && userInfo) {
			const user: UpdateUserRequest = {
				firstName: userInfo.firstName,
				lastName: userInfo.lastName,
				email: emailUser.user.email!,
				username: userInfo.email,
				providerId: emailUser.user.uid,
				isEmailVerified: emailUser.user.emailVerified,
			};

			create(user);
		} else if (googleUser) {
			const name = googleUser.user.displayName!.split(" ");

			const user: UpdateUserRequest = {
				firstName: name[0],
				lastName: name[1],
				email: googleUser.user.email!,
				username: googleUser.user.email!,
				phoneNumber: googleUser.user.phoneNumber,
				providerId: googleUser.user.uid,
				profilePictureUrl: googleUser.user.photoURL,
				isEmailVerified: googleUser.user.emailVerified,
			};

			create(user);
		}
	}, [googleUser, emailUser, userInfo, create]);

	const attemptedCredential = emailUser || googleUser;
	useEffect(() => {
		if (!createUserError) return;

		// A failed or ambiguous API response does not prove the Firebase identity is disposable.
		// Never delete it, and only end the session if it still belongs to this attempt.
		if (attemptedCredential && auth.currentUser?.uid === attemptedCredential.user.uid) {
			void auth.signOut().catch(() => undefined);
		}
		const conflict = backendError && "status" in backendError && backendError.status === 409;
		void Promise.resolve().then(() => {
			setCreateUserErrorMessage(conflict
				? "Your account needs review before you can continue. Contact support."
				: "We couldn't finish setting up your account. Please try again.");
		});
	}, [auth, attemptedCredential, backendError, createUserError]);

	const authError = googleError || emailError;
	const userCred = createUserSuccess ? attemptedCredential : undefined;
	const loading = emailLoading || googleLoading || createUserLoading;

	return [
		signInWithGoogle,
		createWithEmail,
		userCred,
		createdUser,
		loading,
		authError,
		createUserErrorMessage,
		createUserSuccess,
	];
};
