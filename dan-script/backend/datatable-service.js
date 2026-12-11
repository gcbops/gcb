/**
 * Process records for a DataTables server-side request.
 *
 * @param {Array<Object>} records
 * @param {Object} request DataTables request
 * @param {Object} config
 * @return {Object} DataTables server-side response
 */
function processDataTableRequest_(records, request, config = {}) {
  const {
    searchFields = [],
    orderColumns = {},
    maxPageSize = 100,
    defaultOrder = null,
  } = config;

  const data = Array.isArray(records) ? records : [];

  const draw = Math.max(0, Number(request?.draw) || 0);
  const start = Math.max(0, Number(request?.start) || 0);

  const requestedLength = Number(request?.length);
  const length =
    Number.isFinite(requestedLength) && requestedLength > 0
      ? Math.min(requestedLength, maxPageSize)
      : maxPageSize;

  const recordsTotal = data.length;

  /*
   * Global search.
   */
  const searchValue = String(request?.search?.value || "")
    .trim()
    .toLowerCase();

  let filtered = data;

  if (searchValue && searchFields.length) {
    filtered = data.filter((record) =>
      searchFields.some((field) => {
        const value = record?.[field];

        return (
          value != null && String(value).toLowerCase().includes(searchValue)
        );
      }),
    );
  }

  const recordsFiltered = filtered.length;

  /*
   * Sorting.
   */
  const requestedOrder = request?.order?.[0];

  const orderIndex = Number(requestedOrder?.column);
  const orderField = orderColumns[orderIndex];

  const sortField =
    typeof orderField === "string" ? orderField : defaultOrder?.field;

  const sortDirection =
    requestedOrder?.dir === "asc" || requestedOrder?.dir === "desc"
      ? requestedOrder.dir
      : defaultOrder?.direction || "asc";

  if (sortField) {
    const multiplier = sortDirection === "desc" ? -1 : 1;

    filtered = filtered.slice().sort((a, b) => {
      const valueA = a?.[sortField];
      const valueB = b?.[sortField];

      if (valueA == null && valueB == null) return 0;
      if (valueA == null) return 1;
      if (valueB == null) return -1;

      const numberA = Number(valueA);
      const numberB = Number(valueB);

      if (typeof valueA === "number" && typeof valueB === "number") {
        return (numberA - numberB) * multiplier;
      }

      return (
        String(valueA).localeCompare(String(valueB), undefined, {
          numeric: true,
          sensitivity: "base",
        }) * multiplier
      );
    });
  }

  /*
   * Pagination.
   */
  const pageData = filtered.slice(start, start + length);

  return {
    draw,
    recordsTotal,
    recordsFiltered,
    data: pageData,
  };
}

function processDataTableSheet_(sheet, request, config = {}) {
  const {
    headerRow = 1,
    columns = {},
    searchFields = [],
    orderColumns = {},
    maxPageSize = 100,
    defaultOrder = null,
    prefilter = null,
    filterRow = null,
    formatters = {},
  } = config;

  if (!sheet) {
    throw new Error("A valid sheet is required for DataTables processing.");
  }

  const draw = Math.max(0, Math.floor(Number(request?.draw) || 0));
  const start = Math.max(0, Math.floor(Number(request?.start) || 0));

  const requestedLength = Number(request?.length);
  const length =
    Number.isFinite(requestedLength) && requestedLength > 0
      ? Math.min(Math.floor(requestedLength), maxPageSize)
      : maxPageSize;

  const fields = Object.keys(columns);

  if (!fields.length) {
    throw new Error("DataTables sheet processing requires configured columns.");
  }

  const columnNumbers = fields.map((field) => Number(columns[field]));

  if (columnNumbers.some((column) => !Number.isInteger(column) || column < 1)) {
    throw new Error("Invalid sheet column configuration.");
  }

  const minColumn = Math.min(...columnNumbers);
  const maxColumn = Math.max(...columnNumbers);
  const columnOffsets = {};

  fields.forEach((field) => {
    columnOffsets[field] = Number(columns[field]) - minColumn;
  });

  const firstDataRow = headerRow + 1;
  const lastRow = sheet.getLastRow();
  const rowCount = Math.max(0, lastRow - headerRow);

  if (!rowCount) {
    return {
      draw,
      recordsTotal: 0,
      recordsFiltered: 0,
      data: [],
    };
  }

  /*
   * Identify which source rows need to be read.
   *
   * When prefilter is configured, only its column is read initially.
   * This is useful for date ranges because the remaining columns are
   * read only for rows that pass the date filter.
   */
  let matchingIndexes = [];

  if (
    prefilter &&
    typeof prefilter.field === "string" &&
    typeof prefilter.test === "function" &&
    columnOffsets[prefilter.field] !== undefined
  ) {
    const prefilterColumn = Number(columns[prefilter.field]);

    const prefilterValues = sheet
      .getRange(firstDataRow, prefilterColumn, rowCount, 1)
      .getValues();

    prefilterValues.forEach((row, index) => {
      if (prefilter.test(row[0])) {
        matchingIndexes.push(index);
      }
    });
  } else {
    matchingIndexes = Array.from({ length: rowCount }, (_, index) => index);
  }

  /*
   * Group consecutive matching rows so each group can be retrieved
   * with one getRange() call rather than one call per individual row.
   */
  const rowGroups = [];

  matchingIndexes.forEach((index) => {
    const lastGroup = rowGroups[rowGroups.length - 1];

    if (lastGroup && index === lastGroup.end + 1) {
      lastGroup.end = index;
    } else {
      rowGroups.push({
        start: index,
        end: index,
      });
    }
  });

  const candidates = [];
  const valueCache = new WeakMap();

  const getValue = (row, field) => {
    if (columnOffsets[field] === undefined) {
      return undefined;
    }

    let cachedValues = valueCache.get(row);

    if (!cachedValues) {
      cachedValues = {};
      valueCache.set(row, cachedValues);
    }

    if (Object.prototype.hasOwnProperty.call(cachedValues, field)) {
      return cachedValues[field];
    }

    let value = row[columnOffsets[field]];

    if (typeof formatters[field] === "function") {
      value = formatters[field](value, row);
    }

    cachedValues[field] = value;

    return value;
  };

  rowGroups.forEach((group) => {
    const groupLength = group.end - group.start + 1;

    const values = sheet
      .getRange(
        firstDataRow + group.start,
        minColumn,
        groupLength,
        maxColumn - minColumn + 1,
      )
      .getValues();

    values.forEach((row, index) => {
      const sheetRow = firstDataRow + group.start + index;

      if (
        typeof filterRow === "function" &&
        !filterRow((field) => getValue(row, field), row, sheetRow)
      ) {
        return;
      }

      candidates.push({
        row,
        sheetRow,
      });
    });
  });

  // Total after base filters, such as the selected date range.
  const recordsTotal = candidates.length;

  // Apply DataTables global search.
  const searchValue = String(request?.search?.value || "")
    .trim()
    .toLowerCase();

  let filtered = candidates;

  if (searchValue && searchFields.length) {
    filtered = candidates.filter(({ row }) =>
      searchFields.some((field) => {
        const value = getValue(row, field);

        return (
          value != null && String(value).toLowerCase().includes(searchValue)
        );
      }),
    );
  }

  const recordsFiltered = filtered.length;

  // Resolve the requested sort column through the configured whitelist.
  const requestedOrder = request?.order?.[0];
  const orderIndex = Number(requestedOrder?.column);
  const requestedField = orderColumns[orderIndex];

  const sortField =
    typeof requestedField === "string" ? requestedField : defaultOrder?.field;

  const sortDirection =
    requestedOrder?.dir === "asc" || requestedOrder?.dir === "desc"
      ? requestedOrder.dir
      : defaultOrder?.direction || "asc";

  if (sortField && columnOffsets[sortField] !== undefined) {
    const multiplier = sortDirection === "desc" ? -1 : 1;

    filtered.sort((a, b) => {
      const valueA = getValue(a.row, sortField);
      const valueB = getValue(b.row, sortField);

      if (valueA == null && valueB == null) return 0;
      if (valueA == null) return 1;
      if (valueB == null) return -1;

      if (valueA instanceof Date && valueB instanceof Date) {
        return (valueA.getTime() - valueB.getTime()) * multiplier;
      }

      if (typeof valueA === "number" && typeof valueB === "number") {
        return (valueA - valueB) * multiplier;
      }

      return (
        String(valueA).localeCompare(String(valueB), undefined, {
          numeric: true,
          sensitivity: "base",
        }) * multiplier
      );
    });
  }

  // Only convert the requested page into output objects.
  const pageData = filtered.slice(start, start + length).map(({ row }) => {
    const record = {};

    fields.forEach((field) => {
      record[field] = getValue(row, field);
    });

    return record;
  });

  return {
    draw,
    recordsTotal,
    recordsFiltered,
    data: pageData,
  };
}