import { profilePhoto } from "../contracts/profile";

/**
 * The identity provider's photo for PUT /api/users, as the legacy client sent it
 * (App.tsx: profilePictureUrl: user.photoURL). Only approved https hosts are forwarded; the
 * API keeps an existing picture and only fills an empty one. Returns an object to spread
 * into the request body, empty when there is nothing safe to send.
 */
export function providerPhoto(identity: object): {
  profilePictureUrl?: string;
} {
  const photo = profilePhoto((identity as { photoURL?: unknown }).photoURL);
  return photo ? { profilePictureUrl: photo } : {};
}
