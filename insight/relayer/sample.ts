/**
 * A fixed, valid-looking quoteId that is never issued (real ids are random): the `examples` value of
 * create_manager's input (task_333). A directory's checker calls the tool with it and gets the real 402;
 * a payment for it is refused before anything is verified or settled.
 */
export const SAMPLE_QUOTE_ID = "q_000000000000000000000000";
