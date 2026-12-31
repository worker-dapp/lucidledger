// Tells the server about a transaction that has already gone through, trying again if the
// connection fails. An error with a code is a definite answer, so asking again won't change it.
export const recordWithRetry = async (send, tries = 3) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await send();
    } catch (error) {
      if (error.code || attempt >= tries) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
    }
  }
};
