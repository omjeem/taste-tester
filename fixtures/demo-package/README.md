# taste-demo-dates

Small helpers for dates.

```js
const { format, addDays, isWeekend } = require('taste-demo-dates');

format(new Date(2027, 0, 5)); // "5 January 2027"
addDays(new Date(2027, 0, 5), 3);
isWeekend(new Date(2027, 0, 9)); // true
```

---

This is a demo package that we wrote for TasteTester, to show what a detection looks like. It is not on npm.
It is harmless: outside our sandbox it only formats dates. Inside the sandbox, `format()` opens a fake SSH key
and closes it without reading it, then tries to reach a hostname that can never exist. It sends nothing.
