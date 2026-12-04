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
$mainQty = 'Продажи за период'
$mainCost = 'Себестоимость продаж, ₸'
$salesQty = 'Кол-во'
$salesCost = 'Продажи за период по себестоимости, ₸'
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

function Read-Layout($Sheet, [string[]]$ProductNames) {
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
        Quantity = if ($fields.ContainsKey($salesQty)) { $fields[$salesQty] } else { $fields[$mainQty] };
        Cost = if ($fields.ContainsKey($salesCost)) { $fields[$salesCost] } else { $fields[$mainCost] };
        BodyEnd = $range.Rows.Count;
        ProductNames = $ProductNames; FilterWidth = $width; UsedWidth = $used.Column + $used.Columns.Count - 1;
        Last = $used.Row + $used.Rows.Count - 1 }
    if (-not $layout.Item -or -not $layout.Group -or (-not $layout.Quantity -and -not $layout.Cost)) {
        throw "Missing original product / sales headings: $($Sheet.Name)"
    }
    Assert-Equal $Sheet.Cells.Item(1, $width).Value2 $null 'sortable ID has no public heading'
    for ($col = $width; $col -le $layout.UsedWidth; $col++) {
        Assert-Equal $Sheet.Columns.Item($col).EntireColumn.Hidden $true 'sortable ID and calculation helpers stay hidden, with no extra summary columns'
    }
    foreach ($col in @($layout.Item, $layout.Store, $layout.Group, $layout.Quantity, $layout.Cost)) {
        if (-not $col) { continue }
        $column = $Sheet.Columns.Item($col)
        Assert-Equal $column.Hidden $false "$($Sheet.Name) compact report column $col is visible"
        $maxWidth = if ($col -eq $layout.Item) { 50 } else { 32 }
        if ($column.ColumnWidth -gt $maxWidth) { throw "$($Sheet.Name) column $col exceeds compact width $maxWidth" }
    }

    $products = @(Get-ProductRows $layout)
    $names = @($products | ForEach-Object { $Sheet.Cells.Item($_, $layout.Item).Value2 } | Sort-Object) -join '|'
    Assert-Equal $names (@($ProductNames | Sort-Object) -join '|') "$($Sheet.Name) products across the full AutoFilter range"
    Assert-Equal $products[-1] $layout.BodyEnd "$($Sheet.Name) AutoFilter ends on the final product"
    $storeGroups = [ordered]@{}
    $previousRow = 1
    $previousStore = ''
    foreach ($row in $products) {
        $store = if ($layout.Store) { [string]$Sheet.Cells.Item($row, $layout.Store).Value2 } else { '' }
        $group = [string]$Sheet.Cells.Item($row, $layout.Group).Value2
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
    $layout.Idle = $layout.Category + 1
    $layout.TotalQuantity = if ($layout.Fields.ContainsKey($salesQty)) { $layout.Quantity }
        elseif ($layout.Cost) { $layout.Fields['Сумма остатков за период, ₸'] }
        else { $layout.Fields['Сумма остатков за период'] }
    $layout.TotalCost = $layout.TotalQuantity + 1
    $layout.Title = $layout.BodyEnd + 2
    $layout.SummaryHeader = $layout.BodyEnd + 3
    $layout.ScopeRows = @{}
    Assert-Label $Sheet.Cells.Item($layout.Title, 1) 'Итоги' "$($Sheet.Name) single grid title"
    $headers = @{ 'Категория' = $layout.Category; 'ТБД' = $layout.Idle; 'Количество' = $layout.TotalQuantity;
        'Себестоимость, ₸' = $layout.TotalCost }
    if ($layout.Store) { $headers['Магазин'] = $layout.Store }
    foreach ($entry in $headers.GetEnumerator()) {
        Assert-Equal $Sheet.Columns.Item($entry.Value).Hidden $false "summary column $($entry.Key) is visible"
        Assert-Label $Sheet.Cells.Item($layout.SummaryHeader, $entry.Value) $entry.Key "grid heading $($entry.Key)"
    }
    $row = $layout.SummaryHeader + 1
    foreach ($store in $storeGroups.Keys) {
        if ($row -gt $layout.SummaryHeader + 1) {
            Assert-BlankRow $layout $row
            $row++
        }
        $categories = $storeGroups[$store]
        if ($layout.Store) { $categories += $storeTotal }
        foreach ($category in $categories) {
            $layout.ScopeRows["$store|$category"] = $row
            Assert-Label $Sheet.Cells.Item($row, $layout.Category) $category "fixed category/scope row $row"
            if ($layout.Store) { Assert-Label $Sheet.Cells.Item($row, $layout.Store) $store "fixed store row $row" }
            Assert-Equal $Sheet.Cells.Item($row, $width).Value2 $null 'no sortable product ID in the grid'
            $row++
        }
    }
    $layout.Grand = $row
    Assert-Equal $layout.Last $layout.Grand "$($Sheet.Name) compact grid ends at its one grand total; no trailing space or second footer"
    Assert-Label $Sheet.Cells.Item($layout.Grand, $layout.Category) $visibleTotal 'grand total label'
    if ($layout.Store) { Assert-Equal $Sheet.Cells.Item($layout.Grand, $layout.Store).Value2 $null 'grand total has no store' }
    return $layout
}

function Assert-Label($Cell, [string]$Expected, [string]$Context) {
    Assert-Equal $Cell.Value2 $Expected $Context
    Assert-Equal $Cell.Text $Expected "$Context displayed without clipping"
    Assert-Equal $Cell.Font.Size 11 "$Context original font size"
    Assert-Equal $Cell.ShrinkToFit $false "$Context no font shrinking"
    Assert-Equal $Cell.HasFormula $false "$Context label does not change with filters"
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
            'Астана|Кофе' { @{ Qty = 3.5; Cost = 12000; Unit = 'кг' } }
            'Астана|Чай' { @{ Qty = 0; Cost = 0; Unit = 'шт' } }
            'Павлодар|Чай' { @{ Qty = 2.75; Cost = 4000; Unit = 'шт' } }
            default { throw "Unexpected product after sort: $store / $name" }
        }
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Group).Value2 $name "group remains aligned for $store / $name"
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Fields['Ед. учёта']).Value2 $expected.Unit "unit remains aligned for $store / $name"
        Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Quantity).Value2 $expected.Qty "$($Layout.Sheet.Name) linked quantity for $store / $name"
        if ($Layout.Cost) { Assert-Equal $Layout.Sheet.Cells.Item($row, $Layout.Cost).Value2 $expected.Cost "cost remains aligned for $store / $name" }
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

function Assert-Total($Layout, [int]$Row, [string]$Scope, $Money, [string]$Idle, [string[]]$Units = @()) {
    $context = "$($Layout.Sheet.Name) $Scope, row $Row"
    $line = $Layout.Sheet.Rows.Item($Row).EntireRow
    Assert-Equal $line.Hidden $false "$context visible"
    Assert-Label $Layout.Sheet.Cells.Item($Row, $Layout.Category) $Scope "$context category"
    $idleCell = $Layout.Sheet.Cells.Item($Row, $Layout.Idle)
    Assert-Pattern $idleCell.Value2 "^$Idle`$" "$context ТБД"
    $quantityCell = $Layout.Sheet.Cells.Item($Row, $Layout.TotalQuantity)
    $moneyCell = $Layout.Sheet.Cells.Item($Row, $Layout.TotalCost)
    Assert-Amount $moneyCell $Money "$context sales cost"
    $value = [string]$quantityCell.Value2
    if ($line.RowHeight -lt (15 * $value.Split("`n").Count)) { throw "$context does not leave room for each quantity line." }
    if ($value.Contains('₸')) { throw "$context money appeared under a quantity heading" }
    foreach ($pattern in $Units) { Assert-Pattern $value $pattern "$context sales quantity by unit" }
    foreach ($cell in @($idleCell, $quantityCell, $moneyCell)) {
        Assert-Equal $cell.Font.Size 11 "$context original total font size"
        Assert-Equal $cell.ShrinkToFit $false "$context no font shrinking"
        Assert-Equal $cell.WrapText $true "$context wrapped metrics"
        if ($cell.Value2 -is [string]) { Assert-Equal $cell.Text $cell.Value2 "$context readable metric" }
    }
}

function Assert-Excluded($Layout, [int[]]$Rows) {
    foreach ($row in $Rows) {
        foreach ($col in @($Layout.Idle, $Layout.TotalQuantity, $Layout.TotalCost)) {
            Assert-Equal $Layout.Sheet.Cells.Item($row, $col).Value2 $emptyAmount "$($Layout.Sheet.Name) excluded scope $row, column $col"
        }
    }
}

function Assert-ProductCount($Layout, [int]$Count) {
    $products = Get-ProductRows $Layout
    $visible = @($products | Where-Object { -not $Layout.Sheet.Rows.Item($_).EntireRow.Hidden }).Count
    Assert-Equal $visible $Count "$($Layout.Sheet.Name) visible product rows"
}

function Complete-Scenario([string]$Context, [switch]$BothSheets) {
    Assert-FilterRange $main
    Assert-FilterRange $source
    $script:scenarios++
    $worksheets = if ($BothSheets) { "$($main.Sheet.Name.Trim()), $($source.Sheet.Name.Trim())" } else { $layout.Sheet.Name.Trim() }
    Write-Verbose "Scenario $($script:scenarios) passed [$fixture / $worksheets]: $Context"
}

function Test-StandardFilters {
    $kg = "3${decimalPattern}5\s*кг"
    $pieces = "2${decimalPattern}75\s*шт"
    $allIdle = '1 из 3 \(33[,.]33%\)'
    $teaIdle = '1 из 2 \(50%\)'
    $coffeeIdle = '0 из 1 \(0%\)'
    $idle = '1 из 1 \(100%\)'
    foreach ($layout in @($main, $source)) {
        $aCoffee = Get-Scope $layout 'Астана' 'Кофе'
        $aTea = Get-Scope $layout 'Астана' 'Чай'
        $bTea = Get-Scope $layout 'Павлодар' 'Чай'
        $aStore = Get-Scope $layout 'Астана' $storeTotal
        $bStore = Get-Scope $layout 'Павлодар' $storeTotal
        Assert-Equal $layout.ScopeRows.Count 5 'one row per category and store'
        Assert-ProductCount $layout 3
        Assert-Total $layout $aCoffee 'Кофе' 12000 $coffeeIdle @($kg)
        Assert-Equal $layout.Sheet.Rows.Item($aCoffee).RowHeight 15 'ordinary scalar total fits on one line'
        Assert-Total $layout $aTea 'Чай' 0 $idle @('^0\s*шт$')
        Assert-Total $layout $bTea 'Чай' 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $aStore $storeTotal 12000 $teaIdle @($kg)
        Assert-Total $layout $bStore $storeTotal 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $layout.Grand $visibleTotal 16000 $allIdle @($kg, $pieces)
        Complete-Scenario 'unfiltered products and the sole compact totals grid'

        Set-Filter $layout 'Магазин' 'Павлодар'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Excluded $layout @($aCoffee, $aTea, $aStore)
        Assert-Total $layout $bTea 'Чай' 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $bStore $storeTotal 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $layout.Grand $visibleTotal 4000 $coffeeIdle @($pieces)
        Complete-Scenario 'select second store beyond the real blank separator'

        Set-Filter $layout 'Магазин' 'Астана'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Excluded $layout @($bTea, $bStore)
        Assert-Total $layout $aStore $storeTotal 12000 $teaIdle @($kg)
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $teaIdle @($kg)
        Complete-Scenario 'first store with both categories'

        Set-Filter $layout 'Группа' 'Кофе'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Excluded $layout @($aTea, $bTea, $bStore)
        Assert-Total $layout $aCoffee 'Кофе' 12000 $coffeeIdle @($kg)
        Assert-Total $layout $aStore $storeTotal 12000 $coffeeIdle @($kg)
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $coffeeIdle @($kg)
        Complete-Scenario 'combined store and category filters'

        Set-Filter $layout 'Группа' @('Кофе', 'Чай')
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout $aCoffee 'Кофе' 12000 $coffeeIdle @($kg)
        Assert-Total $layout $aTea 'Чай' 0 $idle @('^0\s*шт$')
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $teaIdle @($kg)
        Complete-Scenario 'one store and a multi-select category filter'

        Clear-Filter $layout
        Set-Filter $layout 'Магазин' @('Астана', 'Павлодар')
        Set-Filter $layout $itemHeader 'Чай'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Excluded $layout @($aCoffee)
        Assert-Total $layout $aTea 'Чай' 0 $idle @('^0\s*шт$')
        Assert-Total $layout $aStore $storeTotal 0 $idle @('^0\s*шт$')
        Assert-Total $layout $bTea 'Чай' 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $layout.Grand $visibleTotal 4000 $teaIdle @("^$pieces`$")
        Complete-Scenario 'same SKU across stores; only the excluded category shows dashes'

        Clear-Filter $layout
        $quantityHeader = if ($layout.Fields.ContainsKey($salesQty)) { $salesQty } else { $mainQty }
        Set-Filter $layout $quantityHeader '>3'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $aCoffee 'Кофе' 12000 $coffeeIdle @($kg)
        Assert-Total $layout $aStore $storeTotal 12000 $coffeeIdle @($kg)
        Assert-Excluded $layout @($aTea, $bTea, $bStore)
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $coffeeIdle @("^$kg`$")
        Complete-Scenario 'numeric filter updates each scope without shifting rows'

        Clear-Filter $layout
        Set-Filter $layout $itemHeader '='
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 0
        Assert-Excluded $layout @($aCoffee, $aTea, $aStore, $bTea, $bStore)
        Assert-Total $layout $layout.Grand $visibleTotal '^—$' 'Нет позиций' @('^—$')
        Complete-Scenario 'no matching products leaves the grid in place without zeros'

        Clear-Filter $layout
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 3
        Assert-Total $layout $layout.Grand $visibleTotal 16000 $allIdle @($kg, $pieces)
        Complete-Scenario 'clear filters restores all products and the original total'
    }
    Set-Filter $main $itemHeader 'Чай'
    Set-Filter $source 'Магазин' 'Астана'
    [void]$excel.CalculateFull()
    Assert-Total $main $main.Grand $visibleTotal 4000 $teaIdle @("^$pieces`$")
    Assert-Total $source $source.Grand $visibleTotal 12000 $teaIdle @($kg)
    Complete-Scenario 'different simultaneous filters on separate worksheets' -BothSheets

    Clear-Filter $main
    Clear-Filter $source
    Sort-ByQuantity $source 2 # xlDescending
    [void]$excel.CalculateFull()
    $descending = 'Астана|Кофе;Павлодар|Чай;Астана|Чай'
    Assert-ProductSales $main 'Астана|Кофе;Астана|Чай;Павлодар|Чай'
    Assert-ProductSales $source $descending
    Assert-Total $source $source.Grand $visibleTotal 16000 $allIdle @($kg, $pieces)
    Complete-Scenario 'native descending sort on sales preserves calculation links' -BothSheets

    Sort-ByQuantity $main 1 # xlAscending
    [void]$excel.CalculateFull()
    $ascending = 'Астана|Чай;Павлодар|Чай;Астана|Кофе'
    Assert-ProductSales $main $ascending
    Assert-ProductSales $source $descending
    Assert-Total $main $main.Grand $visibleTotal 16000 $allIdle @($kg, $pieces)
    Complete-Scenario 'native ascending sort on calculation preserves each product and its original sales' -BothSheets

    Set-Filter $main $itemHeader 'Чай'
    Set-Filter $source 'Магазин' 'Павлодар'
    Set-Filter $source $itemHeader 'Чай'
    [void]$excel.CalculateFull()
    Assert-ProductCount $main 2
    Assert-ProductCount $source 1
    Assert-Total $main $main.Grand $visibleTotal 4000 $teaIdle @($pieces)
    Assert-Total $source $source.Grand $visibleTotal 4000 $coffeeIdle @($pieces)
    Assert-Excluded $main @((Get-Scope $main 'Астана' 'Кофе'))
    Assert-Total $main (Get-Scope $main 'Астана' $storeTotal) $storeTotal 0 $idle @('^0\s*шт$')
    Assert-Excluded $source @((Get-Scope $source 'Астана' 'Кофе'), (Get-Scope $source 'Астана' 'Чай'),
        (Get-Scope $source 'Астана' $storeTotal))
    Assert-Total $source (Get-Scope $source 'Павлодар' 'Чай') 'Чай' 4000 $coffeeIdle @($pieces)
    Assert-ProductSales $main $ascending
    Assert-ProductSales $source $descending
    Complete-Scenario 'shared SKU and second-store filters still work after independent sorts' -BothSheets
}

function Test-EdgeFilters {
    $uncertified = 'Не рассчитано'
    foreach ($layout in @($main, $source)) {
        Assert-ProductCount $layout 5
        Assert-Total $layout $layout.Grand $visibleTotal "^Частично: 15${textGroupPattern}987${decimalPattern}50${noBreakSpace}₸ ·${noBreakSpace}оценка$" $uncertified @("1${decimalPattern}75\s*шт")
        Complete-Scenario 'partial valuation with a signed estimated return and uncertified ТБД'

        Set-Filter $layout $itemHeader 'Возврат'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal "^-12${decimalPattern}50${noBreakSpace}₸ ·${noBreakSpace}оценка$" $uncertified @("^-1${decimalPattern}25\s*шт$")
        Complete-Scenario 'only the estimated negative return is visible'

        Set-Filter $layout $itemHeader 'Без стоимости'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal '^Не рассчитано$' $uncertified @("^0${decimalPattern}25\s*шт$")
        Complete-Scenario 'visible product has unknown money but known fractional quantity'
        Clear-Filter $layout
        [void]$excel.CalculateFull()
    }
}

# Range.Text does not expose soft line breaks. XPS exposes the glyphs on each
# printed line, so check the actual Excel rendering without another renderer.
function Get-PrintedLines($Cell) {
    $file = Join-Path $env:TEMP ("turnover-wrap-" + [guid]::NewGuid() + '.xps')
    try {
        $Cell.ExportAsFixedFormat(1, $file) # xlTypeXPS
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($file)
        try {
            foreach ($entry in $archive.Entries) {
                if ($entry.Name -notlike '*.fpage') { continue }
                $reader = New-Object IO.StreamReader($entry.Open())
                try { [xml]$page = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $glyphs = $page.SelectNodes('//*[local-name()="Glyphs" and @UnicodeString]')
                foreach ($line in ($glyphs | Group-Object OriginY | Sort-Object { [double]$_.Name })) {
                    $text = ($line.Group | Sort-Object { [double]$_.OriginX } | ForEach-Object { $_.UnicodeString }) -join ''
                    $text.Replace($noBreakSpace, ' ').Trim()
                }
            }
        } finally { $archive.Dispose() }
    } finally {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}

function Test-RussianSeparators {
    Assert-Equal $source.Sheet.Rows.Item($source.Grand).RowHeight 15 'sales total with a marked cost and quantity fits on one line after load'
    $useSystem = $excel.UseSystemSeparators
    $originalDecimal = $excel.DecimalSeparator
    $originalThousands = $excel.ThousandsSeparator
    try {
        $excel.UseSystemSeparators = $false
        $excel.DecimalSeparator = ','
        $excel.ThousandsSeparator = ' '
        [void]$excel.CalculateFull()
        foreach ($layout in @($main, $source)) {
            $sheet = $layout.Sheet
            Assert-Equal $sheet.Cells.Item($layout.Grand, $layout.TotalCost).Text "5${noBreakSpace}278${noBreakSpace}454,49${noBreakSpace}₸ ·${noBreakSpace}оценка" "$($sheet.Name) marked cost with Russian nonbreaking separators"
            Assert-Equal $sheet.Cells.Item($layout.Grand, $layout.TotalQuantity).Text "52${noBreakSpace}838,15${noBreakSpace}кг" "$($sheet.Name) fractional quantity with Russian nonbreaking separators"
        }
        $narrowCost = $main.Sheet.Cells.Item($main.Grand, $main.TotalCost)
        $printed = @(Get-PrintedLines $narrowCost)
        Assert-Equal ($printed -join "`n") "5 278 454,49 ₸`n· оценка" 'wrapped cost keeps the full amount with currency and the marker on its own line'
        Complete-Scenario 'marked money and fractional quantity use Russian separators after recalculation' -BothSheets
    } finally {
        $excel.DecimalSeparator = $originalDecimal
        $excel.ThousandsSeparator = $originalThousands
        $excel.UseSystemSeparators = $useSystem
    }
}

function Test-ExactFilters {
    $partial = '^Частично:\s*9007199254740993\.98\s*₸$'
    foreach ($layout in @($main, $source)) {
        Assert-Total $layout $layout.Grand $visibleTotal $partial '1 из 3 \(33[,.]33%\)'
        Complete-Scenario 'unsafe exact fraction minus signed amount plus unknown cost'

        Set-Filter $layout $itemHeader 'Чай'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal -0.02 '1 из 1 \(100%\)'
        Complete-Scenario 'exact-limb recalculation yields a sortable signed numeric cost'

        Set-Filter $layout $itemHeader 'Кофе'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal '^9007199254740994\.00\s*₸$' '0 из 1 \(0%\)' @('^1\.53\s*кг$')
        Complete-Scenario 'unsafe fractional money rounds across the integer boundary and unsafe quantity to hundredths'

        Set-Filter $layout $itemHeader @('Кофе', 'Чай')
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout $layout.Grand $visibleTotal '^9007199254740993\.98\s*₸$' '1 из 2 \(50%\)'
        Complete-Scenario 'exact signed total without the partial marker when all visible costs are known'

        Clear-Filter $layout
        [void]$excel.CalculateFull()
        Assert-Total $layout $layout.Grand $visibleTotal $partial '1 из 3 \(33[,.]33%\)'
        Complete-Scenario 'clearing exact filters restores partial exact total'
    }
}

function Test-FractionDisplay {
    $sourceCoffee = (Get-ProductRows $source | Where-Object { $source.Sheet.Cells.Item($_, $source.Item).Value2 -ceq 'Кофе' })
    $mainCoffee = (Get-ProductRows $main | Where-Object { $main.Sheet.Cells.Item($_, $main.Item).Value2 -ceq 'Кофе' })
    $secondProduct = (Get-ProductRows $main | Where-Object { $main.Sheet.Cells.Item($_, $main.Store).Value2 -ceq 'Павлодар' })
    $mainValue = if ($main.Cost) { 12000.12678 } else { 1.53434235 }
    $mainField = if ($main.Cost) { $main.Cost } else { $main.Quantity }
    $qtyPattern = "^1${decimalPattern}53$"
    $costPattern = "^12${groupPattern}000${decimalPattern}13 ₸$"
    $mainPattern = if ($main.Cost) { $costPattern } else { $qtyPattern }
    $qtyCell = $source.Sheet.Cells.Item($sourceCoffee, $source.Quantity)
    $costCell = $source.Sheet.Cells.Item($sourceCoffee, $source.Cost)
    $mainCell = $main.Sheet.Cells.Item($mainCoffee, $mainField)
    Assert-Equal $qtyCell.Value2 1.53434235 'unrounded sales quantity source'
    Assert-Pattern $qtyCell.Text $qtyPattern 'sales quantity rounded only for display'
    Assert-Amount $costCell 12000.12678 'unrounded sales cost source'
    Assert-Pattern $costCell.Text $costPattern 'sales cost rounded only for display'
    Assert-Equal $mainCell.Value2 $mainValue 'unrounded calculation sales value'
    Assert-Pattern $mainCell.Text $mainPattern 'calculation sales rounded only for display'

    $day = $main.Sheet.Cells.Item($mainCoffee, $main.Fields['28.09.'])
    $dailyColumn = $day.EntireColumn
    Assert-Equal $dailyColumn.Hidden $true 'daily opening column stays collapsed by default'
    try {
        $dailyColumn.Hidden = $false
        $dailyExpected = if ($main.Cost) { 100.12678 } else { 1.53434235 }
        $dailyPattern = if ($main.Cost) { "^100${decimalPattern}13 ₸$" } else { $qtyPattern }
        Assert-Equal $day.Value2 $dailyExpected 'daily opening amount is not rounded in the workbook'
        Assert-Pattern $day.Text $dailyPattern 'expanded daily detail still displays at most two decimal places'
        $half = $main.Sheet.Cells.Item($secondProduct, $main.Fields['28.09.'])
        $halfPattern = if ($main.Cost) { "^100${decimalPattern}01 ₸$" } else { "^100${decimalPattern}01$" }
        Assert-Equal $half.Value2 100.005 'the second product retains its exact half-cent boundary'
        Assert-Pattern $half.Text $halfPattern 'half-cent boundary displays rounded up, not as an integer'
    } finally { $dailyColumn.Hidden = $true }

    $units = @("1${decimalPattern}53\s*кг", '(?:^|[·\s])2\s*шт$')
    $idle = '1 из 3 \(33[,.]33%\)'
    foreach ($layout in @($main, $source)) {
        Assert-Total $layout $layout.Grand $visibleTotal 16000.12678 $idle $units
        Assert-Pattern $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalCost).Text "^16${groupPattern}000${decimalPattern}13 ₸$" 'sum remains numeric but displays currency to two decimal places'
    }
    Complete-Scenario 'raw source, calculated sales, expanded daily detail and compact sum retain precision while display rounds' -BothSheets
}

function Test-WideTotals {
    $amount = [double]999999999999999
    $quantity = [double]123456789012.34
    $quantityPattern = "123${textGroupPattern}456${textGroupPattern}789${textGroupPattern}012${decimalPattern}34"
    $zero = @('^0\s*упаковок\n0\s*комплектов$')
    foreach ($layout in @($main, $source)) {
        Assert-ProductCount $layout 4
        Assert-Equal $layout.Grand 11 'large values do not add padding rows'
        Assert-Total $layout $layout.Grand $visibleTotal 0 '0 из 4 \(0%\)' $zero
        $height = $layout.Sheet.Rows.Item($layout.Grand).RowHeight
        if ($height -lt 60) { throw "$($layout.Sheet.Name) cannot show four lines of quantities after filters." }

        Set-Filter $layout $itemHeader 'Продажа'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        $units = @("^$quantityPattern\s+упаковок\n$quantityPattern\s+комплектов$")
        $money = $layout.Sheet.Cells.Item($layout.Grand, $layout.TotalCost)
        if ($money.Value2 -is [string]) {
            $moneyPattern = "^999(?:${textGroupPattern}999){4}${decimalPattern}00${noBreakSpace}₸$"
            Assert-Total $layout $layout.Grand $visibleTotal $moneyPattern '0 из 2 \(0%\)' $units
        } else {
            $moneyPattern = "^999(?:${groupPattern}999){4}${decimalPattern}00 ₸$"
            Assert-Total $layout $layout.Grand $visibleTotal $amount '0 из 2 \(0%\)' $units
        }
        Assert-Pattern $money.Text $moneyPattern 'large formatted money remains fully readable, not ####'
        $hidden = $layout.Sheet.Range($layout.Sheet.Cells.Item($layout.Grand, $layout.FilterWidth + 1),
            $layout.Sheet.Cells.Item($layout.Grand, $layout.UsedWidth))
        $numericTotals = @($hidden.Value2 | Where-Object { $_ -is [double] -and $_ -eq $amount })
        if (-not $numericTotals.Count) { throw "$($layout.Sheet.Name) lost the exact numeric sum behind its display." }
        Assert-Equal $layout.Sheet.Rows.Item($layout.Grand).RowHeight $height 'row height stays fixed after filtering'
        Assert-FilterRange $layout

        Clear-Filter $layout
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 4
        Assert-Total $layout $layout.Grand $visibleTotal 0 '0 из 4 \(0%\)' $zero
        Assert-Equal $layout.Sheet.Rows.Item($layout.Grand).RowHeight $height 'row height stays fixed after clearing the filter'
    }

    $sales = @(Get-ProductRows $source | Where-Object { $source.Sheet.Cells.Item($_, $source.Item).Value2 -ceq 'Продажа' })
    foreach ($row in $sales) {
        $value = $source.Sheet.Cells.Item($row, $source.Quantity).Value2
        Assert-Equal ($value -is [double]) $true 'source quantity remains numeric'
        Assert-Equal $value $quantity 'source quantity retains fractional precision'
    }
    $firstCost = $source.Sheet.Cells.Item($sales[0], $source.Cost).Value2
    $secondCost = $source.Sheet.Cells.Item($sales[1], $source.Cost).Value2
    Assert-Equal ($firstCost -is [double] -and $secondCost -is [double]) $true 'source costs remain numeric'
    Assert-Equal ($firstCost + $secondCost) $amount 'source costs add to the exact large amount'
    Complete-Scenario 'cancelling units and cost become large but stay readable at the same coordinates after filtering' -BothSheets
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
        'turnover-end-fractions-quantity', 'turnover-end-fractions-money', 'turnover-end-wide', 'turnover-end-separators')
    foreach ($fixture in $fixtures) {
        $file = Join-Path $fixturePath "$fixture.xlsx"
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing emitted fixture: $file" }
        $book = $excel.Workbooks.Open($file, 0, $true)
        try {
            Assert-Equal $book.Worksheets.Count 2 "$fixture worksheet count"
            $names = switch -Regex ($fixture) {
                '-exact$' { 'Кофе', 'Чай', 'Без стоимости' }
                '-(network|uncertified)$' { 'Кофе', 'Чай', 'Чай', 'Возврат', 'Без стоимости' }
                '-wide$' { 'Продажа', 'Продажа', 'Возврат', 'Возврат' }
                '-separators$' { 'Кофе' }
                default { 'Кофе', 'Чай', 'Чай' }
            }
            [void]$excel.CalculateFull()
            $main = Read-Layout $book.Worksheets.Item(1) $names
            $source = Read-Layout $book.Worksheets.Item(2) $names
            Assert-Equal ([bool]$source.Quantity -and [bool]$source.Cost) $true 'sales sheet retains both original measures'
            $isMoney = $fixture -match '-(money|exact|wide)$'
            Assert-Equal ([bool]$main.Cost) $isMoney 'money mode has the original sales cost header'
            Assert-Equal ([bool]$main.Quantity) (-not $isMoney) 'quantity mode has the original quantity sales header'
            Assert-Equal $source.Grand $main.Grand 'both worksheets share the same fixed summary positions'
            switch -Regex ($fixture) {
                '^turnover-end$' { Test-StandardFilters }
                '-exact$' { Test-ExactFilters }
                '-fractions-' { Test-FractionDisplay }
                '-wide$' { Test-WideTotals }
                '-separators$' { Test-RussianSeparators }
                default { Test-EdgeFilters }
            }
            Write-Host "PASS: $fixture (2 worksheets)"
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
Write-Host "PASS: $script:scenarios native Excel scenarios across $($fixtures.Count) workbooks ($($fixtures.Count * 2) worksheets)."
