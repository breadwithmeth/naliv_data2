[CmdletBinding()]
param(
    [string]$FixtureDirectory = $env:TURNOVER_WORKBOOK_FIXTURE_DIR,
    [switch]$RequireExcel
)

$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or
    $null -eq [Type]::GetTypeFromProgID('Excel.Application')) {
    if ($RequireExcel) { throw 'Desktop Excel COM (Excel.Application) is unavailable.' }
    Write-Host 'SKIP: desktop Excel COM (Excel.Application) is unavailable.'
    return
}
if (-not $FixtureDirectory) { throw 'Set TURNOVER_WORKBOOK_FIXTURE_DIR or pass -FixtureDirectory.' }
$fixturePath = (Get-Item -LiteralPath $FixtureDirectory).FullName

$storeTotal = 'Итого'
$visibleTotal = 'Всего'
$emptyAmount = '—'
$itemHeader = 'Номенклатура'
$mainQty = 'Продано, шт'
$mainCost = 'Себестоимость продаж, ₸'
$stockHeader = 'Средний запас, ₸'
$excessHeader = 'Излишек запаса, ₸'
$purchaseHeader = 'Сумма закупа, ₸'
$profitHeader = 'Рентабельность, %'
$retailHeader = 'Сумма продаж, ₸'
$idleTitle = 'ТБД по периодам'
$notCalculated = 'Не рассчитано'
$noBreakSpace = [string][char]160
$script:scenarios = 0

function Assert-Equal($Actual, $Expected, [string]$Context) {
    if ($Actual -cne $Expected) { throw "$Context`: expected <$Expected>, got <$Actual>" }
}

function Assert-Pattern($Actual, [string]$Pattern, [string]$Context) {
    if ([string]$Actual -cnotmatch $Pattern) { throw "$Context`: expected /$Pattern/, got <$Actual>" }
}

function Get-ProductRows($Layout) {
    for ($row = 2; $row -le $Layout.BodyEnd; $row++) {
        if ($Layout.Sheet.Cells.Item($row, $Layout.Item).Value2 -cin $Layout.ProductNames) { $row }
    }
}

function Assert-BlankRow($Layout, [int]$Row) {
    $sheet = $Layout.Sheet
    $range = $sheet.Range($sheet.Cells.Item($Row, 1), $sheet.Cells.Item($Row, $Layout.UsedWidth))
    foreach ($value in $range.Formula) { Assert-Equal ([string]$value) '' "$($sheet.Name) physically empty separator row $Row" }
}

function Read-Layout($Sheet, [string[]]$ProductNames, [bool]$Money) {
    $auto = $Sheet.AutoFilter
    if ($null -eq $auto) { throw "No worksheet AutoFilter: $($Sheet.Name)" }
    $range = $auto.Range
    $width = $range.Columns.Count
    Assert-Equal $range.Row 1 'AutoFilter header row'
    Assert-Equal $range.Column 1 'AutoFilter first column'
    $fields = @{}
    for ($col = 1; $col -lt $width; $col++) {
        $label = [string]$Sheet.Cells.Item(1, $col).Value2
        if (-not $label) { throw "Missing public heading inside the filter: $($Sheet.Name), column $col" }
        $fields[$label] = $col
    }
    $used = $Sheet.UsedRange
    $layout = @{ Sheet = $Sheet; Range = $range; Fields = $fields; Item = $fields[$itemHeader];
        Store = $fields['Магазин']; Group = $fields['Группа'];
        Quantity = $fields[$mainQty]; Cost = $fields[$mainCost]; Money = $Money;
        Stock = if ($Money) { $fields['Средний товарный запас, ₸'] } else { $fields[$stockHeader] };
        Excess = if ($Money) { $fields['Коэффициент оборачиваемости'] } else { $fields[$excessHeader] };
        Purchase = if ($Money) { $null } else { $fields[$purchaseHeader] };
        Profit = if ($Money) { $null } else { $fields[$profitHeader] };
        BodyEnd = $range.Rows.Count;
        ProductNames = $ProductNames; FilterWidth = $width; UsedWidth = $used.Column + $used.Columns.Count - 1;
        Last = $used.Row + $used.Rows.Count - 1 }
    if (-not $layout.Item -or -not $layout.Group -or -not $layout.Stock -or -not $layout.Cost -or -not $layout.Excess) {
        throw "Missing product or cost headings: $($Sheet.Name)"
    }
    Assert-Equal ([bool]$layout.Quantity) (-not $Money) 'only quantity basis has the quantity sales heading'
    Assert-Equal ([bool]$layout.Purchase) (-not $Money) 'only quantity basis has the purchase columns'
    Assert-Equal ([bool]$layout.Profit) (-not $Money) 'only quantity basis has the profitability column'
    if (-not $Money) {
        Assert-Equal $fields.ContainsKey('Закуплено, шт') $true 'purchase quantity column'
        Assert-Equal $Sheet.Cells.Item(1, $layout.Profit).Comment.Text() "(Сумма продаж − Сумма закупа) / Сумма закупа × 100. Если закупа за период не было — пусто" 'profitability header note'
    }
    Assert-Equal ($fields.ContainsKey('Источник стоимости')) $false 'no provenance column'
    Assert-Equal $Sheet.Cells.Item(1, $width).Value2 $null 'sortable ID has no public heading'
    for ($col = $width; $col -le $layout.UsedWidth; $col++) {
        Assert-Equal $Sheet.Columns.Item($col).EntireColumn.Hidden $true 'sortable ID and calculation helpers stay hidden, with no extra summary columns'
    }
    foreach ($col in @($layout.Item, $layout.Store, $layout.Group, $layout.Quantity, $layout.Stock, $layout.Cost, $layout.Excess)) {
        if ($col) { Assert-Equal $Sheet.Columns.Item($col).Hidden $false "report column $col is visible" }
    }

    $products = @(Get-ProductRows $layout)
    $names = @($products | ForEach-Object { $Sheet.Cells.Item($_, $layout.Item).Value2 } | Sort-Object) -join '|'
    Assert-Equal $names (@($ProductNames | Sort-Object) -join '|') "$($Sheet.Name) products across the full AutoFilter range"
    Assert-Equal $products[-1] $layout.BodyEnd "$($Sheet.Name) AutoFilter ends on the final product"
    $storeGroups = [ordered]@{}
    $units = @()
    $previousRow = 1
    $previousStore = ''
    foreach ($row in $products) {
        $store = if ($layout.Store) { [string]$Sheet.Cells.Item($row, $layout.Store).Value2 } else { '' }
        $group = [string]$Sheet.Cells.Item($row, $layout.Group).Value2
        $unit = [string]$Sheet.Cells.Item($row, $fields['Ед. учёта']).Value2
        if ($unit -cnotin $units) { $units += $unit }
        $skip = if ($previousRow -gt 1 -and $previousStore -cne $store) { 2 } else { 1 }
        Assert-Equal $row ($previousRow + $skip) "$($Sheet.Name) product body has no headers or subtotals"
        if ($skip -eq 2) { Assert-BlankRow $layout ($row - 1) }
        if (-not $storeGroups.Contains($store)) { $storeGroups[$store] = @() }
        if ($group -cnotin $storeGroups[$store]) { $storeGroups[$store] += $group }
        if ($null -eq $Sheet.Cells.Item($row, $width).Value2) { throw "Missing sortable product ID: $($Sheet.Name), row $row" }
        $previousRow = $row
        $previousStore = $store
    }
    for ($row = 2; $row -le $layout.BodyEnd; $row++) {
        $line = $Sheet.Rows.Item($row).EntireRow
        Assert-Equal $line.Hidden $false "$($Sheet.Name) row $row initially visible"
        Assert-Equal $line.OutlineLevel 1 "$($Sheet.Name) row $row has no row outline"
    }

    Assert-BlankRow $layout ($layout.BodyEnd + 1)
    $layout.Category = $layout.Group
    $layout.Idle = $layout.Item
    $layout.TotalStock = $layout.Stock
    $layout.TotalCost = $layout.Cost
    $layout.TotalExcess = $layout.Excess
    $layout.TotalPurchase = $layout.Purchase
    $layout.TotalProfit = $layout.Profit
    $layout.TotalRetail = $fields[$retailHeader]
    $layout.Unit = $fields['Ед. учёта']
    $layout.Units = $units
    $layout.UnitRows = @{}
    $layout.UnitQuantity = if ($Money) { $fields['Дней в периоде'] } else { $layout.Quantity }
    $layout.Title = $layout.BodyEnd + 2
    $layout.SummaryHeader = $layout.BodyEnd + 3
    $layout.ScopeRows = @{}
    Assert-Label $Sheet.Cells.Item($layout.Title, 1) 'Итоги' "$($Sheet.Name) single grid title"
    $headers = @{}
    if ($Money) {
        if ($layout.Store) { $headers['Магазин'] = $layout.Store }
        $headers['Ед. учёта'] = $layout.Unit
        $headers[$stockHeader] = $layout.TotalStock
        $headers[$mainCost] = $layout.TotalCost
        $headers[$excessHeader] = $layout.TotalExcess
        $headers['Продано'] = $layout.UnitQuantity
    } else {
        foreach ($field in $fields.GetEnumerator()) { if ($field.Value -notin @($layout.Category, $layout.Idle)) { $headers[$field.Key] = $field.Value } }
    }
    $headers['Категория'] = $layout.Category
    $headers['ТБД'] = $layout.Idle
    foreach ($entry in $headers.GetEnumerator()) {
        if ($Sheet.Columns.Item($entry.Value).Hidden) {
            Assert-Equal $Sheet.Cells.Item($layout.SummaryHeader, $entry.Value).Value2 $entry.Key "collapsed daily heading $($entry.Key)"
            continue
        }
        Assert-Label $Sheet.Cells.Item($layout.SummaryHeader, $entry.Value) $entry.Key "grid heading $($entry.Key)"
    }
    $gridHeaders = @($Sheet.Range($Sheet.Cells.Item($layout.SummaryHeader, 1),
        $Sheet.Cells.Item($layout.SummaryHeader, $layout.UsedWidth)).Value2 | Where-Object { $null -ne $_ })
    Assert-Equal $gridHeaders.Count $headers.Count 'the grid has only the contracted headings'
    $row = $layout.SummaryHeader + 1
    foreach ($store in $storeGroups.Keys) {
        if ($row -gt $layout.SummaryHeader + 1) {
            Assert-BlankRow $layout $row
            $row++
        }
        $categories = $storeGroups[$store]
        if ($layout.Store) { $categories += $storeTotal }
        foreach ($category in $categories) {
            $row = Read-UnitRows $layout $row
            $layout.ScopeRows["$store|$category"] = $row
            Assert-Label $Sheet.Cells.Item($row, $layout.Category) $category "fixed category/scope row $row"
            if ($layout.Store) { Assert-Label $Sheet.Cells.Item($row, $layout.Store) $store "fixed store row $row" }
            Assert-Equal $Sheet.Cells.Item($row, $width).Value2 $null 'no sortable product ID in the grid'
            $row++
        }
    }
    $layout.Grand = Read-UnitRows $layout $row
    $layout.IdleTitle = $layout.Grand + 2
    $layout.IdleFirst = if ($layout.Store) { $layout.Store } else { $layout.Category }
    $layout.IdleRows = $(if ($layout.Store) { $storeGroups.Count } else { 0 }) + 1
    Assert-Equal $layout.Last ($layout.IdleTitle + 1 + $layout.IdleRows) "$($Sheet.Name) the period idle table is the only content after the grand total"
    Assert-BlankRow $layout ($layout.Grand + 1)
    Assert-Label $Sheet.Cells.Item($layout.Grand, $layout.Category) $visibleTotal 'grand total label'
    if ($layout.Store) { Assert-Equal $Sheet.Cells.Item($layout.Grand, $layout.Store).Value2 $null 'grand total has no store' }
    return $layout
}

# Unit rows come first and the money row closes the scope. Returns the money row.
function Read-UnitRows($Layout, [int]$Row) {
    $units = @{}
    while ($true) {
        $unit = [string]$Layout.Sheet.Cells.Item($Row, $Layout.Unit).Value2
        if ($unit -ceq '₸') { break }
        if ($unit -cnotin $Layout.Units) { throw "Unexpected unit <$unit> in totals row $Row" }
        $units[$unit] = $Row
        $Row++
    }
    $Layout.UnitRows[[string]$Row] = $units
    return $Row
}

function Assert-Label($Cell, [string]$Expected, [string]$Context) {
    Assert-Equal $Cell.Value2 $Expected $Context
    Assert-Equal $Cell.Text $Expected "$Context displayed without clipping"
    Assert-Equal $Cell.Font.Size 11 "$Context original font size"
    Assert-Equal $Cell.ShrinkToFit $false "$Context no font shrinking"
    Assert-Equal $Cell.HasFormula $false "$Context label does not change with filters"
}

function Assert-IdleTable($Layout) {
    $sheet = $Layout.Sheet
    $expected = $Layout.IdleExpected
    Assert-Label $sheet.Cells.Item($Layout.IdleTitle, 1) $idleTitle 'period idle table title'
    $headerRow = $Layout.IdleTitle + 1
    $first = $Layout.IdleFirst
    for ($i = 0; $i -lt $expected.Header.Count; $i++) {
        $cell = $sheet.Cells.Item($headerRow, $first + $i)
        Assert-Equal $cell.Value2 $expected.Header[$i] "idle table heading $i"
        Assert-Equal $cell.HasFormula $false "idle table heading $i is static"
    }
    Assert-Equal $sheet.Rows.Item($headerRow).RowHeight 30 'idle table header row height'
    Assert-Equal $expected.Rows.Count $Layout.IdleRows 'one expectation per idle table row'
    for ($line = 0; $line -lt $expected.Rows.Count; $line++) {
        $row = $headerRow + 1 + $line
        Assert-Equal $sheet.Rows.Item($row).EntireRow.Hidden $false "idle table row $row stays visible under every filter"
        Assert-Equal $sheet.Rows.Item($row).RowHeight 15 "idle table row $row is one line"
        for ($i = 0; $i -lt $expected.Rows[$line].Count; $i++) {
            $cell = $sheet.Cells.Item($row, $first + $i)
            Assert-Equal $cell.Value2 $expected.Rows[$line][$i] "idle table row $row cell $i does not follow the product filter"
            Assert-Equal $cell.HasFormula $false "idle table row $row cell $i is a static result"
            Assert-Equal $cell.HorizontalAlignment -4131 "idle table row $row cell $i is left-aligned"
            Assert-Equal $cell.Text $expected.Rows[$line][$i] "idle table row $row cell $i is readable"
        }
    }
}

function Get-IdleExpectation([string]$Fixture, [bool]$Split) {
    $month = 'Прошлый месяц (01.08.2026–31.08.2026)'
    $quarter = 'Прошлый квартал (01.04.2026–30.06.2026)'
    $none = 'Не рассчитан'
    $header = @($month, $quarter)
    $rows = switch -Regex ($Fixture) {
        '-(uncertified|exact)$' { @(@('Астана', '1 из 2 (50%)', '1 из 2 (50%)'), @('Павлодар', $none, $none), @($visibleTotal, $none, $none)) }
        '-network$' { @(,@($none, $none)) }
        '-chronological$' { @(@('Астана', '1 из 2 (50%)', '0 из 2 (0%)'), @($visibleTotal, '1 из 2 (50%)', '0 из 2 (0%)')) }
        '-wide$' { @(@('Астана', '4 из 4 (100%)', '0 из 4 (0%)'), @($visibleTotal, '4 из 4 (100%)', '0 из 4 (0%)')) }
        '-separators$' { @(@('Астана', '1 из 1 (100%)', '0 из 1 (0%)'), @($visibleTotal, '1 из 1 (100%)', '0 из 1 (0%)')) }
        default { @(@('Астана', '1 из 2 (50%)', '1 из 2 (50%)'), @('Павлодар', '0 из 1 (0%)', '0 из 1 (0%)'), @($visibleTotal, '1 из 3 (33,33%)', '1 из 3 (33,33%)')) }
    }
    if ($rows[0] -is [string]) { $rows = @(,$rows) } # a single row would otherwise flatten
    if ($Split) { $header = @('Магазин') + $header }
    return @{ Header = $header; Rows = $rows }
}

function Assert-FilterRange($Layout) {
    $auto = $Layout.Sheet.AutoFilter
    if ($null -eq $auto) { throw "$($Layout.Sheet.Name) lost its AutoFilter." }
    $range = $auto.Range
    Assert-Equal $range.Row 1 "$($Layout.Sheet.Name) effective AutoFilter top row"
    Assert-Equal $range.Column 1 "$($Layout.Sheet.Name) effective AutoFilter first column"
    Assert-Equal $range.Rows.Count $Layout.BodyEnd "$($Layout.Sheet.Name) effective AutoFilter bottom row"
    Assert-Equal $range.Columns.Count $Layout.FilterWidth "$($Layout.Sheet.Name) effective AutoFilter width"
    $grid = $Layout.Sheet.Range($Layout.Sheet.Rows.Item($Layout.Title), $Layout.Sheet.Rows.Item($Layout.Grand))
    Assert-Equal $grid.EntireRow.Hidden $false 'filter never hides any summary row'
    Assert-Label $Layout.Sheet.Cells.Item($Layout.Title, 1) 'Итоги' 'grid title stays in place'
    Assert-Label $Layout.Sheet.Cells.Item($Layout.Grand, $Layout.Category) $visibleTotal 'grand total stays in place'
    foreach ($entry in $Layout.ScopeRows.GetEnumerator()) {
        $store, $category = $entry.Key.Split('|')
        Assert-Label $Layout.Sheet.Cells.Item($entry.Value, $Layout.Category) $category 'scope stays in place'
        if ($Layout.Store) { Assert-Label $Layout.Sheet.Cells.Item($entry.Value, $Layout.Store) $store 'store stays in place' }
    }
    foreach ($row in @($Layout.ScopeRows.Values) + @($Layout.Grand)) {
        Assert-GridRow $Layout $row
        foreach ($unitRow in $Layout.UnitRows[[string]$row].Values) { Assert-GridRow $Layout $unitRow }
    }
    if (-not $Layout.Money) { Assert-VisibleTotals $Layout }
    Assert-IdleTable $Layout
}

function Set-Filter($Layout, [string]$Header, $Criteria) {
    [void]$Layout.Sheet.Activate()
    $field = $Layout.Fields[$Header]
    if (-not $field) { throw "AutoFilter field not found: $Header" }
    if ($Criteria -is [array]) { [void]$Layout.Range.AutoFilter($field, [object[]]$Criteria, 7) } # xlFilterValues
    else { [void]$Layout.Range.AutoFilter($field, $Criteria) }
}

function Clear-Filter($Layout) {
    [void]$Layout.Sheet.Activate()
    if ($Layout.Sheet.FilterMode) { [void]$Layout.Sheet.ShowAllData() }
}

function Sort-ByQuantity($Layout, [int]$Order) {
    [void]$Layout.Sheet.Activate()
    $auto = $Layout.Sheet.AutoFilter
    $sort = $auto.Sort
    $column = $auto.Range.Columns.Item($Layout.Quantity)
    [void]$sort.SortFields.Clear()
    [void]$sort.SortFields.Add($column, 0, $Order) # xlSortOnValues
    $sort.Header = 1 # xlYes
    [void]$sort.Apply()
}

function Assert-ProductSales($Layout, [string]$Order) {
    $items = foreach ($row in (Get-ProductRows $Layout)) {
        $store = $Layout.Sheet.Cells.Item($row, $Layout.Store).Value2
        $name = $Layout.Sheet.Cells.Item($row, $Layout.Item).Value2
        $expected = switch ("$store|$name") {
            'Астана|Кофе' { @{ Qty = 3.5; Cost = 12000; Excess = 0; Unit = 'кг' } }
            'Астана|Чай' { @{ Qty = 0; Cost = 0; Excess = 25; Unit = 'шт' } }
            'Павлодар|Чай' { @{ Qty = 2.75; Cost = 4000; Excess = 0; Unit = 'шт' } }
            default { throw "Unexpected product after sort: $store / $name" }
        }
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Group).Value2 $name "group remains aligned for $store / $name"
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Fields['Ед. учёта']).Value2 $expected.Unit "unit remains aligned for $store / $name"
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Quantity).Value2 $expected.Qty "quantity remains aligned for $store / $name"
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Cost).Value2 $expected.Cost "cost remains aligned for $store / $name"
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Stock).Value2 150 "stock cost remains aligned for $store / $name"
        $excess = $Layout.Sheet.Cells.Item($row, $Layout.Excess)
        Assert-Amount $excess $expected.Excess "product excess remains aligned for $store / $name"
        Assert-Equal $excess.HasFormula $false 'excess on products is static'
        Assert-Equal $excess.FormatConditions.Count 0 'product excess has no coefficient bands'
        "$store|$name"
    }
    Assert-Equal ($items -join ';') $Order "$($Layout.Sheet.Name) product order"
}

function Get-Scope($Layout, [string]$Store, [string]$Category) {
    $row = $Layout.ScopeRows["$Store|$Category"]
    if (-not $row) { throw "Missing scope: $($Layout.Sheet.Name) $Store|$Category" }
    return $row
}

function Assert-Amount($Cell, $Expected, [string]$Context) {
    if ($Expected -is [string]) { Assert-Pattern $Cell.Value2 $Expected $Context }
    else {
        if ($null -eq $Cell.Value2 -or $Cell.Value2 -is [string]) { throw "$Context must be numeric, got <$($Cell.Value2)>" }
        Assert-Equal $Cell.Value2 $Expected $Context
        Assert-Pattern $Cell.Text "^-?\d{1,3}(?:${groupPattern}\d{3})*${decimalPattern}\d{2} ₸$" "$Context display with two decimals and currency"
    }
}

function Assert-GridRow($Layout, [int]$Row) {
    $context = "$($Layout.Sheet.Name) totals row $Row"
    $line = $Layout.Sheet.Rows.Item($Row).EntireRow
    Assert-Equal $line.Hidden $false "$context visible"
    Assert-Equal $line.RowHeight 15 "$context exactly one line"
    $metrics = @($Layout.TotalStock, $Layout.TotalCost, $Layout.TotalExcess, $Layout.UnitQuantity)
    if (-not $Layout.Money) { $metrics += @($Layout.TotalPurchase, $Layout.TotalProfit, $Layout.TotalRetail, $Layout.Fields['Коэффициент оборачиваемости'], $Layout.Fields['Дни оборота'], $Layout.Fields['Средний товарный запас'], $Layout.Fields['Закуплено, шт']) }
    foreach ($col in @($Layout.Store, $Layout.Category, $Layout.Idle) + $metrics) {
        if (-not $col) { continue }
        $cell = $Layout.Sheet.Cells.Item($Row, $col)
        if ($null -eq $cell.Value2) { continue }
        Assert-Equal $cell.Font.Name 'Calibri' "$context column $col font"
        Assert-Equal $cell.Font.Size 11 "$context column $col font size"
        Assert-Equal $cell.ShrinkToFit $false "$context column $col no font shrinking"
        Assert-Equal $cell.WrapText $false "$context column $col no wrapping"
        if ($cell.Text -like '*#*') { throw "$context column $col clipped value: <$($cell.Text)>" }
        if ($cell.Value2 -is [string]) { Assert-Equal $cell.Text $cell.Value2 "$context column $col readable text" }
        if ($col -eq $Layout.Idle) { Assert-Equal $cell.HorizontalAlignment -4131 "$context ТБД is left-aligned" }
        if ($col -in $metrics) { Assert-Equal $cell.HorizontalAlignment -4152 "$context column $col right-aligned" }
    }
}

function Assert-Total($Layout, [int]$Row, [string]$Scope, $Stock, $Cost, $Excess, [string]$Idle, [string[]]$Units) {
    $sheet = $Layout.Sheet
    $context = "$($sheet.Name) $Scope, row $Row"
    Assert-Label $sheet.Cells.Item($Row, $Layout.Category) $Scope "$context category"
    Assert-Pattern $sheet.Cells.Item($Row, $Layout.Idle).Value2 "^$Idle`$" "$context ТБД"
    Assert-Amount $sheet.Cells.Item($Row, $Layout.TotalStock) $Stock "$context stock cost"
    Assert-Amount $sheet.Cells.Item($Row, $Layout.TotalCost) $Cost "$context sales cost"
    Assert-Amount $sheet.Cells.Item($Row, $Layout.TotalExcess) $Excess "$context excess stock"
    Assert-Equal $Units.Count $Layout.Units.Count "$context one expectation per unit"
    for ($i = 0; $i -lt $Units.Count; $i++) {
        $unitRow = $Layout.UnitRows[[string]$Row][$Layout.Units[$i]]
        if (-not $unitRow) { Assert-Equal $Units[$i] $emptyAmount "$context has no unit $($Layout.Units[$i])"; continue }
        $value = $sheet.Cells.Item($unitRow, $Layout.UnitQuantity).Value2
        Assert-Equal ($value -is [string]) $true "$context sold quantity for unit $i is text"
        Assert-Pattern $value "^$($Units[$i])`$" "$context sales quantity for unit $i"
    }
}

function Assert-Profit($Layout, [int]$Row, $Purchase, $Profit) {
    $sheet = $Layout.Sheet
    $context = "$($sheet.Name) row $Row"
    Assert-Amount $sheet.Cells.Item($Row, $Layout.TotalPurchase) $Purchase "$context purchase cost"
    $cell = $sheet.Cells.Item($Row, $Layout.TotalProfit)
    if ($Profit -is [string]) { Assert-Pattern $cell.Value2 $Profit "$context profitability" }
    else {
        if ($null -eq $cell.Value2 -or $cell.Value2 -is [string]) { throw "$context profitability must be numeric, got <$($cell.Value2)>" }
        Assert-Equal ([math]::Round([double]$cell.Value2, 6)) ([math]::Round([double]$Profit, 6)) "$context profitability value"
        Assert-Pattern $cell.Text "^-?\d+${decimalPattern}\d{2}%$" "$context profitability displays two decimals and a percent sign"
    }
}

function Assert-Excluded($Layout, [int[]]$Rows) {
    foreach ($row in $Rows) {
        $columns = @($Layout.Idle, $Layout.TotalStock, $Layout.TotalCost, $Layout.TotalExcess)
        if (-not $Layout.Money) { $columns += @($Layout.TotalPurchase, $Layout.TotalProfit, $Layout.TotalRetail) }
        foreach ($col in $columns) {
            Assert-Equal $Layout.Sheet.Cells.Item($row, $col).Value2 $emptyAmount "$($Layout.Sheet.Name) excluded scope $row, column $col"
        }
        foreach ($unitRow in $Layout.UnitRows[[string]$row].Values) {
            Assert-Equal $Layout.Sheet.Cells.Item($unitRow, $Layout.UnitQuantity).Value2 $emptyAmount "excluded unit row $unitRow"
        }
    }
}

function Assert-ProductCount($Layout, [int]$Count) {
    $products = Get-ProductRows $Layout
    $visible = @($products | Where-Object { -not $Layout.Sheet.Rows.Item($_).EntireRow.Hidden }).Count
    Assert-Equal $visible $Count "$($Layout.Sheet.Name) visible product rows"
}

function Assert-Near($Actual, $Expected, [string]$Context) {
    if ($Expected -is [string]) { Assert-Equal $Actual $Expected $Context; return }
    if ($Actual -isnot [double] -or [math]::Abs($Actual - $Expected) -gt 1e-6 * [math]::Max(1.0, [math]::Abs([double]$Expected))) {
        throw "$Context`: expected <$Expected>, got <$Actual>"
    }
}

# Recalculate every unit row and the retail total from the products now visible, wherever a sort has put them.
function Assert-VisibleTotals($Layout) {
    $sheet = $Layout.Sheet
    $fields = $Layout.Fields
    $days = @($fields.GetEnumerator() | Where-Object { $_.Key -cmatch '^\d{2}\.\d{2}\.$' } | Sort-Object Value | ForEach-Object { $_.Value })
    $products = @(Get-ProductRows $Layout | Where-Object { -not $sheet.Rows.Item($_).EntireRow.Hidden })
    $scopes = @($Layout.ScopeRows.GetEnumerator() | ForEach-Object { $store, $category = $_.Key.Split('|'); @{ Row = $_.Value; Store = $store; Category = $category } })
    $scopes += @{ Row = $Layout.Grand; Store = $null; Category = $visibleTotal }
    foreach ($scope in $scopes) {
        $members = @($products | Where-Object {
            ($null -eq $scope.Store -or -not $Layout.Store -or $sheet.Cells.Item($_, $Layout.Store).Value2 -ceq $scope.Store) -and
            ($scope.Category -cin @($storeTotal, $visibleTotal) -or $sheet.Cells.Item($_, $Layout.Group).Value2 -ceq $scope.Category) })
        $retail = 0.0
        foreach ($row in $members) { $retail += [double]$sheet.Cells.Item($row, $Layout.TotalRetail).Value2 }
        $expectedRetail = if ($members.Count) { $retail } else { $emptyAmount }
        Assert-Near $sheet.Cells.Item($scope.Row, $Layout.TotalRetail).Value2 $expectedRetail "retail total, row $($scope.Row)"
        foreach ($unit in $Layout.UnitRows[[string]$scope.Row].GetEnumerator()) {
            $context = "$($scope.Store) $($scope.Category), $($unit.Key), row $($unit.Value)"
            $cell = { param($label) $sheet.Cells.Item($unit.Value, $fields[$label]).Value2 }
            $rows = @($members | Where-Object { $sheet.Cells.Item($_, $Layout.Unit).Value2 -ceq $unit.Key })
            if (-not $rows.Count) {
                foreach ($label in 'Сумма остатков за период', 'Средний товарный запас', 'Коэффициент оборачиваемости', 'Дни оборота', 'Закуплено, шт') {
                    Assert-Equal (& $cell $label) $emptyAmount "$context $label without products"
                }
                continue
            }
            $sums = @(foreach ($day in $days) { $sum = 0.0; foreach ($row in $rows) { $sum += [double]$sheet.Cells.Item($row, $day).Value2 }; $sum })
            for ($i = 0; $i -lt $days.Count; $i++) { Assert-Near $sheet.Cells.Item($unit.Value, $days[$i]).Value2 $sums[$i] "$context day $i" }
            $weighted = 0.0; $weight = 0.0; $sold = 0.0
            for ($i = 0; $i -lt $sums.Count; $i++) {
                $part = if ($i -eq 0 -or $i -eq $sums.Count - 1) { 0.5 } else { 1 }
                if ($sums[$i] -gt 1e-9) { $weighted += $sums[$i] * $part; $weight += $part }
            }
            foreach ($row in $rows) { $sold += [double]::Parse([string]$sheet.Cells.Item($row, $Layout.Quantity).Value2) }
            $average = if ($weight) { $weighted / $weight } else { 0.0 }
            Assert-Near (& $cell 'Сумма остатков за период') $weighted "$context weighted stock"
            Assert-Near (& $cell 'Средний товарный запас') $average "$context average stock"
            $ratio = if ($sold -ge 0 -and $average -gt 0) { $sold / $average } else { $emptyAmount }
            Assert-Near (& $cell 'Коэффициент оборачиваемости') $ratio "$context turnover"
            $turnoverDays = if ($ratio -is [double] -and $ratio -gt 0) { $days.Count / $ratio } else { $emptyAmount }
            Assert-Near (& $cell 'Дни оборота') $turnoverDays "$context turnover days"
        }
    }
}

function Complete-Scenario([string]$Context) {
    Assert-FilterRange $layout
    $script:scenarios++
    Write-Verbose "Scenario $($script:scenarios) passed [$fixture / $($layout.Sheet.Name)]: $Context"
}

function Test-StandardFilters {
    $kg = "3${decimalPattern}5"
    $pieces = "2${decimalPattern}75"
    $allIdle = '1 из 3 \(33[,.]33%\)'
    $teaIdle = '1 из 2 \(50%\)'
    $active = '0 из 1 \(0%\)'
    $idle = '1 из 1 \(100%\)'
    $aCoffee = Get-Scope $layout 'Астана' 'Кофе'
    $aTea = Get-Scope $layout 'Астана' 'Чай'
    $bTea = Get-Scope $layout 'Павлодар' 'Чай'
    $aStore = Get-Scope $layout 'Астана' $storeTotal
    $bStore = Get-Scope $layout 'Павлодар' $storeTotal
    Assert-Equal $layout.ScopeRows.Count 5 'one row per category and store'
    Assert-ProductCount $layout 3
    Assert-Total $layout $aCoffee 'Кофе' 150 12000 0 $active @($kg, '—')
    Assert-Total $layout $aTea 'Чай' 150 0 25 $idle @('—', '0')
    Assert-Total $layout $bTea 'Чай' 150 4000 0 $active @('—', $pieces)
    Assert-Total $layout $aStore $storeTotal 300 12000 25 $teaIdle @($kg, '0')
    Assert-Total $layout $bStore $storeTotal 150 4000 0 $active @('—', $pieces)
    Assert-Total $layout $layout.Grand $visibleTotal 450 16000 25 $allIdle @($kg, $pieces)
    Assert-Profit $layout $aCoffee 10000 50
    Assert-Profit $layout $aTea 0 '^—$'
    Assert-Profit $layout $bTea 5000 20
    Assert-Profit $layout $aStore 10000 50
    Assert-Profit $layout $bStore 5000 20
    Assert-Profit $layout $layout.Grand 15000 40
    $grandExcess = $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalExcess)
    Assert-Equal $grandExcess.FormatConditions.Count 0 'grand excess has no coefficient bands'
    Complete-Scenario 'unfiltered products and the sole compact totals grid'

    Set-Filter $layout 'Магазин' 'Павлодар'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Excluded $layout @($aCoffee, $aTea, $aStore)
    Assert-Total $layout $bTea 'Чай' 150 4000 0 $active @('—', $pieces)
    Assert-Total $layout $bStore $storeTotal 150 4000 0 $active @('—', $pieces)
    Assert-Total $layout $layout.Grand $visibleTotal 150 4000 0 $active @('—', $pieces)
    Assert-Profit $layout $layout.Grand 5000 20
    Complete-Scenario 'select second store beyond the real blank separator; the idle table keeps its static values'

    Set-Filter $layout 'Магазин' 'Астана'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 2
    Assert-Excluded $layout @($bTea, $bStore)
    Assert-Total $layout $aStore $storeTotal 300 12000 25 $teaIdle @($kg, '0')
    Assert-Total $layout $layout.Grand $visibleTotal 300 12000 25 $teaIdle @($kg, '0')
    Complete-Scenario 'first store with both categories'

    Set-Filter $layout 'Группа' 'Кофе'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Excluded $layout @($aTea, $bTea, $bStore)
    Assert-Total $layout $aCoffee 'Кофе' 150 12000 0 $active @($kg, '—')
    Assert-Total $layout $aStore $storeTotal 150 12000 0 $active @($kg, '—')
    Assert-Total $layout $layout.Grand $visibleTotal 150 12000 0 $active @($kg, '—')
    Assert-Profit $layout $layout.Grand 10000 50
    Complete-Scenario 'combined filters hide the idle product and bring its excess total from 25 to 0; the purchase and profitability totals follow, the idle table does not'

    Set-Filter $layout 'Группа' @('Кофе', 'Чай')
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 2
    Assert-Total $layout $aCoffee 'Кофе' 150 12000 0 $active @($kg, '—')
    Assert-Total $layout $aTea 'Чай' 150 0 25 $idle @('—', '0')
    Assert-Total $layout $layout.Grand $visibleTotal 300 12000 25 $teaIdle @($kg, '0')
    Complete-Scenario 'one store and a multi-select category filter'

    Set-Filter $layout 'Группа' 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Total $layout $layout.Grand $visibleTotal 150 0 25 $idle @('—', '0')
    Complete-Scenario 'only idle stock remains and contributes its closing cost to excess'

    Clear-Filter $layout
    Set-Filter $layout 'Магазин' @('Астана', 'Павлодар')
    Set-Filter $layout $itemHeader 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 2
    Assert-Excluded $layout @($aCoffee)
    Assert-Total $layout $aTea 'Чай' 150 0 25 $idle @('—', '0')
    Assert-Total $layout $aStore $storeTotal 150 0 25 $idle @('—', '0')
    Assert-Total $layout $bTea 'Чай' 150 4000 0 $active @('—', $pieces)
    Assert-Total $layout $layout.Grand $visibleTotal 300 4000 25 $teaIdle @('—', $pieces)
    Complete-Scenario 'same SKU across stores; only the excluded category shows dashes'

    Clear-Filter $layout
    Set-Filter $layout $mainQty '>3'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Total $layout $aCoffee 'Кофе' 150 12000 0 $active @($kg, '—')
    Assert-Total $layout $aStore $storeTotal 150 12000 0 $active @($kg, '—')
    Assert-Excluded $layout @($aTea, $bTea, $bStore)
    Assert-Total $layout $layout.Grand $visibleTotal 150 12000 0 $active @($kg, '—')
    Complete-Scenario 'numeric filter updates each scope without shifting rows'

    Clear-Filter $layout
    Set-Filter $layout $itemHeader '='
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 0
    Assert-Excluded $layout @($aCoffee, $aTea, $aStore, $bTea, $bStore)
    Assert-Total $layout $layout.Grand $visibleTotal '^—$' '^—$' '^—$' 'Нет позиций' @('—', '—')
    Assert-Equal $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalPurchase).Value2 $emptyAmount 'no visible product: no purchase total'
    Assert-Equal $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalProfit).Value2 $emptyAmount 'no visible product: no profitability'
    Complete-Scenario 'no matching products leaves the grid in place without zeros'

    Clear-Filter $layout
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 3
    Assert-Total $layout $layout.Grand $visibleTotal 450 16000 25 $allIdle @($kg, $pieces)
    Complete-Scenario 'clear filters restores all products and the original total'

    Sort-ByQuantity $layout 2 # xlDescending
    [void]$excel.CalculateFull()
    Assert-ProductSales $layout 'Астана|Кофе;Павлодар|Чай;Астана|Чай'
    Assert-Total $layout $layout.Grand $visibleTotal 450 16000 25 $allIdle @($kg, $pieces)
    Complete-Scenario 'native descending sort preserves each product and its cost fields'

    Set-Filter $layout $itemHeader 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 2
    Assert-Excluded $layout @($aCoffee)
    Assert-Total $layout $aStore $storeTotal 150 0 25 $idle @('—', '0')
    Assert-Total $layout $layout.Grand $visibleTotal 300 4000 25 $teaIdle @('—', $pieces)
    Assert-ProductSales $layout 'Астана|Кофе;Павлодар|Чай;Астана|Чай'
    Complete-Scenario 'tea-only filter after descending sort uses the matching products'

    Clear-Filter $layout
    Sort-ByQuantity $layout 1 # xlAscending
    [void]$excel.CalculateFull()
    Assert-ProductSales $layout 'Астана|Чай;Павлодар|Чай;Астана|Кофе'
    Assert-Total $layout $layout.Grand $visibleTotal 450 16000 25 $allIdle @($kg, $pieces)
    Complete-Scenario 'ascending sort after clearing filters preserves values'

    Set-Filter $layout 'Магазин' 'Павлодар'
    Set-Filter $layout $itemHeader 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Excluded $layout @($aCoffee, $aTea, $aStore)
    Assert-Total $layout $bTea 'Чай' 150 4000 0 $active @('—', $pieces)
    Assert-Total $layout $layout.Grand $visibleTotal 150 4000 0 $active @('—', $pieces)
    Assert-ProductSales $layout 'Астана|Чай;Павлодар|Чай;Астана|Кофе'
    Complete-Scenario 'store and shared-SKU filters still work after ascending sort'
}

function Test-ChronologicalStock {
    $coffee = Get-Scope $layout 'Астана' 'Кофе'
    $tea = Get-Scope $layout 'Астана' 'Чай'
    $store = Get-Scope $layout 'Астана' $storeTotal
    $kg = "3${decimalPattern}5"
    $pieces = "2${decimalPattern}75"
    # Half-day on the first date; the final date has no positive stock.
    $average = (120 * 0.5 + 300) / 1.5
    $active = '0 из 1 \(0%\)'
    Assert-ProductCount $layout 2
    Assert-Total $layout $coffee 'Кофе' 120 12000 0 $active @($kg, '—')
    Assert-Total $layout $tea 'Чай' 300 4000 0 $active @('—', $pieces)
    Assert-Total $layout $store $storeTotal $average 16000 0 '0 из 2 \(0%\)' @($kg, $pieces)
    Assert-Total $layout $layout.Grand $visibleTotal $average 16000 0 '0 из 2 \(0%\)' @($kg, $pieces)
    Complete-Scenario 'store and grand averages combine daily values, not product averages'

    Set-Filter $layout $itemHeader 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Excluded $layout @($coffee)
    Assert-Total $layout $store $storeTotal 300 4000 0 $active @('—', $pieces)
    Assert-Total $layout $layout.Grand $visibleTotal 300 4000 0 $active @('—', $pieces)
    Complete-Scenario 'stock average follows the visible in-stock dates independently of excess'
}

function Test-EdgeFilters {
    Assert-ProductCount $layout 5
    $cost = "^Частично: 15${textGroupPattern}987${decimalPattern}50${noBreakSpace}₸$"
    $partialExcess = "^Частично: 225${decimalPattern}00${noBreakSpace}₸$"
    Assert-Total $layout $layout.Grand $visibleTotal 750 $cost $partialExcess $notCalculated @("3${decimalPattern}5", "1${decimalPattern}75")
    Assert-Amount $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalPurchase) "^Частично: 15${textGroupPattern}000${decimalPattern}00${noBreakSpace}₸$" 'partial purchase total'
    Assert-Pattern $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalProfit).Value2 "^Частично: 40${decimalPattern}00%$" 'partial profitability total'
    Complete-Scenario 'partial valuation with a signed return and uncertified ТБД'

    Set-Filter $layout $itemHeader 'Возврат'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Total $layout $layout.Grand $visibleTotal 150 -12.5 200 $notCalculated @('—', "-1${decimalPattern}25")
    Complete-Scenario 'negative sales do not raise excess above the closing stock cost'

    Set-Filter $layout $itemHeader 'Без стоимости'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Total $layout $layout.Grand $visibleTotal 150 '^Не рассчитано$' '^Не рассчитано$' $notCalculated @('—', "0${decimalPattern}25")
    Complete-Scenario 'visible product has unknown money but known fractional quantity'
}

function Test-RussianSeparators {
    $useSystem = $excel.UseSystemSeparators
    $originalDecimal = $excel.DecimalSeparator
    $originalThousands = $excel.ThousandsSeparator
    try {
        $excel.UseSystemSeparators = $false
        $excel.DecimalSeparator = ','
        $excel.ThousandsSeparator = ' '
        [void]$excel.CalculateFull()
        $cost = $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalCost)
        $qty = $layout.Sheet.Cells.Item($layout.UnitRows[[string]$layout.Grand][$layout.Units[0]], $layout.UnitQuantity)
        Assert-Equal $cost.Value2 5278454.49 'complete sales cost remains numeric'
        Assert-Pattern $cost.Text '^5[ \u00a0]278[ \u00a0]454,49 ₸$' 'numeric cost displays Russian grouping and decimal separator'
        Assert-Equal $qty.Text "52${noBreakSpace}838,15" 'unit-free quantity text uses Russian nonbreaking grouping'
        Complete-Scenario 'money and fractional quantity use Russian separators after recalculation'
    } finally {
        $excel.DecimalSeparator = $originalDecimal
        $excel.ThousandsSeparator = $originalThousands
        $excel.UseSystemSeparators = $useSystem
    }
}

function Test-ExactFilters {
    $partial = "^Частично:\s*9007199254740993${decimalPattern}98\s*₸$"
    $coffee = "1${decimalPattern}53"
    $pieces = "0${decimalPattern}25"
    $partialExcess = "^Частично:\s*10000000000000025${decimalPattern}13\s*₸$"
    Assert-Total $layout $layout.Grand $visibleTotal '^Не рассчитано$' $partial $partialExcess '1 из 3 \(33[,.]33%\)' @($coffee, $pieces)
    Complete-Scenario 'unsafe exact fraction minus signed amount plus unknown cost'

    Set-Filter $layout $itemHeader 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Total $layout $layout.Grand $visibleTotal 150 -0.02 25 '1 из 1 \(100%\)' @('—', '0')
    Complete-Scenario 'signed exact cost and stock average recalculate after hiding the unsafe product'

    Set-Filter $layout $itemHeader 'Кофе'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 1
    Assert-Total $layout $layout.Grand $visibleTotal '^Не рассчитано$' "^9007199254740994${decimalPattern}00\s*₸$" "^10000000000000000${decimalPattern}13\s*₸$" '0 из 1 \(0%\)' @($coffee, '—')
    Complete-Scenario 'unsafe fractional money rounds across the integer boundary and unsafe quantity to hundredths'

    Set-Filter $layout $itemHeader @('Кофе', 'Чай')
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 2
    Assert-Total $layout $layout.Grand $visibleTotal '^Не рассчитано$' "^9007199254740993${decimalPattern}98\s*₸$" "^10000000000000025${decimalPattern}13\s*₸$" '1 из 2 \(50%\)' @($coffee, '0')
    Complete-Scenario 'exact signed total without the partial marker when all visible costs are known'

    Clear-Filter $layout
    [void]$excel.CalculateFull()
    Assert-Total $layout $layout.Grand $visibleTotal '^Не рассчитано$' $partial $partialExcess '1 из 3 \(33[,.]33%\)' @($coffee, $pieces)
    Complete-Scenario 'clearing exact filters restores partial exact total'
}

function Test-FractionDisplay {
    $sheet = $layout.Sheet
    $coffee = Get-ProductRows $layout | Where-Object { $sheet.Cells.Item($_, $layout.Item).Value2 -ceq 'Кофе' }
    $secondProduct = Get-ProductRows $layout | Where-Object { $sheet.Cells.Item($_, $layout.Store).Value2 -ceq 'Павлодар' }
    $qtyPattern = "^1${decimalPattern}53$"
    $costCell = $sheet.Cells.Item($coffee, $layout.Cost)
    Assert-Amount $costCell 12000.12678 'unrounded sales cost'
    Assert-Pattern $costCell.Text "^12${groupPattern}000${decimalPattern}13 ₸$" 'sales cost rounded only for display'
    if ($layout.Quantity) {
        $qtyCell = $sheet.Cells.Item($coffee, $layout.Quantity)
        Assert-Equal $qtyCell.Value2 1.53434235 'unrounded sales quantity'
        Assert-Pattern $qtyCell.Text $qtyPattern 'sales quantity rounded only for display'
    }

    $day = $sheet.Cells.Item($coffee, $layout.Fields['28.09.'])
    $dailyColumn = $day.EntireColumn
    Assert-Equal $dailyColumn.Hidden $true 'daily opening column stays collapsed by default'
    try {
        $dailyColumn.Hidden = $false
        $dailyExpected = if ($layout.Money) { 100.12678 } else { 1.53434235 }
        $dailyPattern = if ($layout.Money) { "^100${decimalPattern}13 ₸$" } else { $qtyPattern }
        Assert-Equal $day.Value2 $dailyExpected 'daily opening amount is not rounded in the workbook'
        Assert-Pattern $day.Text $dailyPattern 'expanded daily detail displays at most two decimal places'
        $half = $sheet.Cells.Item($secondProduct, $layout.Fields['28.09.'])
        $halfPattern = if ($layout.Money) { "^100${decimalPattern}01 ₸$" } else { "^100${decimalPattern}01$" }
        Assert-Equal $half.Value2 100.005 'second product retains its exact half-cent boundary'
        Assert-Pattern $half.Text $halfPattern 'half-cent boundary displays rounded up, not as an integer'
    } finally { $dailyColumn.Hidden = $true }

    # Daily sums: 300.13178, 450, 600; endpoints count half.
    $averageStock = 450.032945
    Assert-Total $layout $layout.Grand $visibleTotal $averageStock 16000.12678 25 '1 из 3 \(33[,.]33%\)' @("1${decimalPattern}53", '2')
    Assert-Pattern $sheet.Cells.Item($layout.Grand, $layout.TotalCost).Text "^16${groupPattern}000${decimalPattern}13 ₸$" 'sum displays currency to two decimal places'
    Assert-Pattern $sheet.Cells.Item($layout.Grand, $layout.TotalStock).Text "^450${decimalPattern}03 ₸$" 'unrounded daily stock averages display the same cent as the site'
    Complete-Scenario 'sales, daily detail and sums retain precision while display rounds'
}

function Test-WideTotals {
    $amount = [double]999999999999999
    $quantity = [double]123456789012.34
    $quantityPattern = "123${textGroupPattern}456${textGroupPattern}789${textGroupPattern}012${decimalPattern}34"
    Assert-ProductCount $layout 4
    Assert-Equal $layout.Grand 17 'large values do not add padding rows'
    Assert-Total $layout $layout.Grand $visibleTotal 600 0 400 '0 из 4 \(0%\)' @('0', '0')
    Complete-Scenario 'cancelling amounts have one row per scope'

    Set-Filter $layout $itemHeader 'Продажа'
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 2
    Assert-Total $layout $layout.Grand $visibleTotal 300 $amount 0 '0 из 2 \(0%\)' @($quantityPattern, $quantityPattern)
    $money = $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalCost)
    Assert-Pattern $money.Text "^999(?:${groupPattern}999){4}${decimalPattern}00 ₸$" 'large formatted money remains fully readable, not ####'
    $sales = @(Get-ProductRows $layout | Where-Object { $layout.Sheet.Cells.Item($_, $layout.Item).Value2 -ceq 'Продажа' })
    foreach ($row in $sales) {
        $value = $layout.Sheet.Cells.Item($row, $layout.Quantity).Value2
        Assert-Equal ($value -is [double]) $true 'source quantity remains numeric'
        Assert-Equal $value $quantity 'source quantity retains fractional precision'
    }
    $firstCost = $layout.Sheet.Cells.Item($sales[0], $layout.Cost).Value2
    $secondCost = $layout.Sheet.Cells.Item($sales[1], $layout.Cost).Value2
    Assert-Equal ($firstCost -is [double] -and $secondCost -is [double]) $true 'source costs remain numeric'
    Assert-Equal ($firstCost + $secondCost) $amount 'source costs add to the exact large amount'
    Complete-Scenario 'large filtered values stay readable at the same coordinates and row height'

    Clear-Filter $layout
    [void]$excel.CalculateFull()
    Assert-ProductCount $layout 4
    Assert-Total $layout $layout.Grand $visibleTotal 600 0 400 '0 из 4 \(0%\)' @('0', '0')
    Complete-Scenario 'clearing filters restores cancelled amounts without changing row height'
}

$excel = $null
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
    $decimalPattern = [regex]::Escape([string]$excel.International(3)) # xlDecimalSeparator
    $groupPattern = [regex]::Escape([string]$excel.International(4)) # xlThousandsSeparator
    $textGroupPattern = [regex]::Escape(([string]$excel.International(4)).Replace(' ', $noBreakSpace))
    $fixtures = @('turnover-end', 'turnover-end-uncertified', 'turnover-end-network', 'turnover-end-exact',
        'turnover-end-fractions-quantity', 'turnover-end-fractions-money', 'turnover-end-wide',
        'turnover-end-separators', 'turnover-end-chronological')
    foreach ($fixture in $fixtures) {
        $file = Join-Path $fixturePath "$fixture.xlsx"
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing emitted fixture: $file" }
        $book = $excel.Workbooks.Open($file, 0, $true)
        try {
            Assert-Equal $book.Worksheets.Count 1 "$fixture worksheet count"
            $names = switch -Regex ($fixture) {
                '-exact$' { 'Кофе', 'Чай', 'Без стоимости' }
                '-(network|uncertified)$' { 'Кофе', 'Чай', 'Чай', 'Возврат', 'Без стоимости' }
                '-chronological$' { 'Кофе', 'Чай' }
                '-wide$' { 'Продажа', 'Продажа', 'Возврат', 'Возврат' }
                '-separators$' { 'Кофе' }
                default { 'Кофе', 'Чай', 'Чай' }
            }
            [void]$excel.CalculateFull()
            $isMoney = $fixture -match '-(money|exact)$'
            $sheet = $book.Worksheets.Item(1)
            Assert-Equal $sheet.Name 'Оборачиваемость' "$fixture sheet name"
            $layout = Read-Layout $sheet $names $isMoney
            $layout.IdleExpected = Get-IdleExpectation $fixture ([bool]$layout.Store)
            switch -Regex ($fixture) {
                '^turnover-end$' { Test-StandardFilters }
                '-chronological$' { Test-ChronologicalStock }
                '-exact$' { Test-ExactFilters }
                '-fractions-' { Test-FractionDisplay }
                '-wide$' { Test-WideTotals }
                '-separators$' { Test-RussianSeparators }
                default { Test-EdgeFilters }
            }
            Write-Host "PASS: $fixture (1 worksheet)"
        } finally {
            $book.Close($false)
            [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book)
        }
    }
} finally {
    if ($null -ne $excel) {
        $excel.Quit()
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel)
    }
}
Write-Host "PASS: $script:scenarios native Excel scenarios across $($fixtures.Count) workbooks ($($fixtures.Count) worksheets)."
