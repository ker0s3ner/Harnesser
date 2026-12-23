// Where the bundled pictures are: the app serves them from its root, the web demo from a folder.
export const asset = (path: string) => `${import.meta.env.BASE_URL}${path}`;
