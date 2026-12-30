import { z } from 'zod';

// Without this zod tries to build code from text, which the security policy of our pages forbids. It has to happen before
// the first schema is made, so every file here takes zod from this one.
z.config({ jitless: true });

export { z };
