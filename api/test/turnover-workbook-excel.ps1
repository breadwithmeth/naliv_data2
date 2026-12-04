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

$categoryTotal = 'Итого по категории'
$storeTotal = 'Итого по магазину'
$visibleTotal = 'Итого по видимым товарам'
$footerTitle = 'Итого по всей выгрузке — без учёта фильтра'
$itemHeader = 'Номенклатура'
$mainQty = 'Продажи за период'
$mainCost = 'Себестоимость продаж, ₸'
$salesQty = 'Кол-во'
$salesCost = 'Продажи за период по себестоимости, ₸'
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

function Get-InlineRows($Layout) {
    for ($row = 2; $row -le $Layout.BodyEnd; $row++) {
        $label = [string]$Layout.Sheet.Cells.Item($row, $Layout.Item).Value2
        if ($label.StartsWith($categoryTotal) -or $label.StartsWith($storeTotal)) { $row }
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
    $inline = @(Get-InlineRows $layout)
    if (-not $inline.Count) { throw "Missing inline totals: $($Sheet.Name)" }
    Assert-Equal $inline[-1] $layout.BodyEnd "$($Sheet.Name) AutoFilter ends on the final inline subtotal"
    for ($row = 2; $row -le $layout.BodyEnd; $row++) {
        $line = $Sheet.Rows.Item($row).EntireRow
        Assert-Equal $line.Hidden $false "$($Sheet.Name) row $row initially visible"
        Assert-Equal $line.OutlineLevel 1 "$($Sheet.Name) row $row has no row outline"
    }
    foreach ($row in $inline) {
        $item = $Sheet.Cells.Item($row, $layout.Item)
        Assert-Equal $item.HasFormula $true 'inline label contains dynamic ТБД'
        Assert-Equal $Sheet.Cells.Item($row, $width).Value2 $null 'inline subtotal does not have a product ID'
        if ($item.Value2.StartsWith($categoryTotal)) {
            if (($row - 1) -notin $products) { throw "Category subtotal is not under its products: $($Sheet.Name), row $row" }
            Assert-Equal $Sheet.Cells.Item($row, $layout.Group).Value2 $Sheet.Cells.Item($row - 1, $layout.Group).Value2 'category subtotal group key column'
            if ($layout.Store) {
                Assert-Equal $Sheet.Cells.Item($row, $layout.Store).Value2 $Sheet.Cells.Item($row - 1, $layout.Store).Value2 'category subtotal store key column'
            }
        } else {
            if (-not $layout.Store) { throw 'Unexpected store subtotal on network sheet.' }
            Assert-Pattern $Sheet.Cells.Item($row - 1, $layout.Item).Value2 "^$categoryTotal" 'store subtotal follows the final category'
            Assert-Equal $Sheet.Cells.Item($row, $layout.Group).Value2 $null 'store subtotal has no category'
            Assert-Equal $Sheet.Cells.Item($row, $layout.Store).Value2 $Sheet.Cells.Item($row - 1, $layout.Store).Value2 'store subtotal uses the store key column'
            if ($row -lt $layout.BodyEnd) {
                Assert-BlankRow $layout ($row + 1)
                if (-not $Sheet.Cells.Item($row + 2, $layout.Store).Value2 -or $Sheet.Cells.Item($row + 2, $layout.Item).Value2) {
                    throw 'Expected next store heading after the internal blank row.'
                }
            }
        }
    }

    Assert-BlankRow $layout ($layout.BodyEnd + 1)
    $layout.Grand = $layout.BodyEnd + 2
    $layout.Footer = $layout.Grand + 1
    Assert-Pattern $Sheet.Cells.Item($layout.Grand, $layout.Item).Value2 "^$visibleTotal" 'one grand total outside AutoFilter'
    Assert-Equal $Sheet.Cells.Item($layout.Grand, $layout.Item).HasFormula $true 'grand label contains dynamic ТБД'
    Assert-Equal $Sheet.Cells.Item($layout.Footer, $layout.Item).Value2 $footerTitle 'distinct whole-export heading directly follows the grand total'
    Assert-Equal $Sheet.Cells.Item($layout.Footer + 1, $layout.Item).Value2 'ИТОГО' 'authoritative footer row keeps its label'
    foreach ($row in @($inline) + @($layout.Grand, $layout.Footer, ($layout.Footer + 1))) {
        $height = $Sheet.Rows.Item($row).RowHeight
        if ($height -le 0 -or $height -gt 21) { throw "$($Sheet.Name) summary row $row is not compact: $height points" }
        Assert-Equal $Sheet.Cells.Item($row, $layout.Item).WrapText $false 'single-line compact labels'
    }
    return $layout
}

function Assert-FilterRange($Layout) {
    $auto = $Layout.Sheet.AutoFilter
    if ($null -eq $auto) { throw "$($Layout.Sheet.Name) lost its AutoFilter." }
    $range = $auto.Range
    Assert-Equal $range.Row 1 "$($Layout.Sheet.Name) effective AutoFilter top row"
    Assert-Equal $range.Column 1 "$($Layout.Sheet.Name) effective AutoFilter first column"
    Assert-Equal $range.Rows.Count $Layout.BodyEnd "$($Layout.Sheet.Name) effective AutoFilter bottom row"
    Assert-Equal $range.Columns.Count $Layout.FilterWidth "$($Layout.Sheet.Name) effective AutoFilter width"
    Assert-Equal $Layout.Sheet.Rows.Item($Layout.Grand).EntireRow.Hidden $false 'filter never hides the dynamic grand total'
}

function Read-Footer($Layout) {
    $values = @()
    for ($row = $Layout.Footer; $row -le $Layout.Last; $row++) {
        Assert-Equal $Layout.Sheet.Rows.Item($row).EntireRow.Hidden $false 'filter never hides a whole-export footer row'
        for ($col = 1; $col -le $Layout.FilterWidth; $col++) { $values += $Layout.Sheet.Cells.Item($row, $col).Value2 }
    }
    ConvertTo-Json -InputObject $values -Compress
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

function Find-Inline($Layout, [string]$Store, [string]$Group, [string]$Scope) {
    foreach ($row in (Get-InlineRows $Layout)) {
        $label = [string]$Layout.Sheet.Cells.Item($row, $Layout.Item).Value2
        if (-not $label.StartsWith($Scope)) { continue }
        $actualStore = if ($Layout.Store) { $Layout.Sheet.Cells.Item($row, $Layout.Store).Value2 }
        $actualGroup = $Layout.Sheet.Cells.Item($row, $Layout.Group).Value2
        if ([string]$actualStore -ceq $Store -and [string]$actualGroup -ceq $Group) { return $row }
    }
    throw "Missing inline subtotal: $($Layout.Sheet.Name) $Store|$Group|$Scope"
}

function Assert-Amount($Cell, $Expected, [string]$Context) {
    if ($Expected -is [string]) { Assert-Pattern $Cell.Value2 $Expected $Context }
    else {
        if ($null -eq $Cell.Value2 -or $Cell.Value2 -is [string]) { throw "$Context must be numeric, got <$($Cell.Value2)>" }
        Assert-Equal $Cell.Value2 $Expected $Context
        Assert-Pattern $Cell.Text '^-?\d[\d\s.,]*[.,]\d{2}\s*₸$' "$Context display with two decimals and currency"
    }
}

function Assert-Total($Layout, [int]$Row, [string]$Scope, $Money, [string]$Idle, [string[]]$Units = @()) {
    $context = "$($Layout.Sheet.Name) $Scope, row $Row"
    Assert-Equal $Layout.Sheet.Rows.Item($Row).EntireRow.Hidden $false "$context visible"
    Assert-Pattern $Layout.Sheet.Cells.Item($Row, $Layout.Item).Value2 ("^$Scope · $Idle`$") "$context combined label and ТБД"
    if ($Layout.Cost) { Assert-Amount $Layout.Sheet.Cells.Item($Row, $Layout.Cost) $Money "$context sales cost" }
    if ($Layout.Quantity) {
        $value = [string]$Layout.Sheet.Cells.Item($Row, $Layout.Quantity).Value2
        if ($value.Contains('₸')) { throw "$context money appeared under a quantity heading" }
        foreach ($pattern in $Units) { Assert-Pattern $value $pattern "$context sales quantity by unit" }
    }
}

function Assert-InlineHidden($Layout) {
    foreach ($row in (Get-InlineRows $Layout)) {
        Assert-Equal $Layout.Sheet.Rows.Item($row).EntireRow.Hidden $true 'item filter hides inline subtotal rows'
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
    Assert-Equal (Read-Footer $main) $mainFooter "$Context, calculation footer"
    Assert-Equal (Read-Footer $source) $sourceFooter "$Context, sales footer"
    $script:scenarios++
    $worksheets = if ($BothSheets) { "$($main.Sheet.Name.Trim()), $($source.Sheet.Name.Trim())" } else { $layout.Sheet.Name.Trim() }
    Write-Verbose "Scenario $($script:scenarios) passed [$fixture / $worksheets]: $Context"
}

function Test-StandardFilters {
    $kg = '3[,.]5\s*кг'
    $pieces = '2[,.]75\s*шт'
    $allIdle = 'ТБД: 1 из 3 \(33[,.]33\s*%\)'
    $teaIdle = 'ТБД: 1 из 2 \(50\s*%\)'
    $coffeeIdle = 'ТБД: 0 из 1 \(0\s*%\)'
    $idle = 'ТБД: 1 из 1 \(100\s*%\)'
    foreach ($layout in @($main, $source)) {
        $aCoffee = Find-Inline $layout 'Астана' 'Кофе' $categoryTotal
        $aTea = Find-Inline $layout 'Астана' 'Чай' $categoryTotal
        $bTea = Find-Inline $layout 'Павлодар' 'Чай' $categoryTotal
        $aStore = Find-Inline $layout 'Астана' '' $storeTotal
        $bStore = Find-Inline $layout 'Павлодар' '' $storeTotal
        Assert-Equal @(Get-InlineRows $layout).Count 5 'one row per category and store'
        Assert-ProductCount $layout 3
        Assert-Total $layout $aCoffee $categoryTotal 12000 $coffeeIdle @($kg)
        Assert-Total $layout $aTea $categoryTotal 0 $idle @('^0\s*шт$')
        Assert-Total $layout $bTea $categoryTotal 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $aStore $storeTotal 12000 $teaIdle @($kg)
        Assert-Total $layout $bStore $storeTotal 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $layout.Grand $visibleTotal 16000 $allIdle @($kg, $pieces)
        Complete-Scenario 'unfiltered compact rows, no extra grid or row outline'

        Set-Filter $layout 'Магазин' 'Павлодар'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Equal $layout.Sheet.Rows.Item($aStore).EntireRow.Hidden $true 'other store subtotal is filtered out'
        Assert-Total $layout $bTea $categoryTotal 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $bStore $storeTotal 4000 $coffeeIdle @($pieces)
        Assert-Total $layout $layout.Grand $visibleTotal 4000 $coffeeIdle @($pieces)
        Complete-Scenario 'select second store beyond the real blank separator'

        Set-Filter $layout 'Магазин' 'Астана'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout $aStore $storeTotal 12000 $teaIdle @($kg)
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $teaIdle @($kg)
        Complete-Scenario 'first store with both categories'

        Set-Filter $layout 'Группа' 'Кофе'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Equal $layout.Sheet.Rows.Item($aTea).EntireRow.Hidden $true 'different category subtotal is filtered out'
        Assert-Equal $layout.Sheet.Rows.Item($aStore).EntireRow.Hidden $true 'group filter hides store subtotal with no category'
        Assert-Total $layout $aCoffee $categoryTotal 12000 $coffeeIdle @($kg)
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $coffeeIdle @($kg)
        Complete-Scenario 'combined store and category filters'

        Set-Filter $layout 'Группа' @('Кофе', 'Чай')
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout $aCoffee $categoryTotal 12000 $coffeeIdle @($kg)
        Assert-Total $layout $aTea $categoryTotal 0 $idle @('^0\s*шт$')
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $teaIdle @($kg)
        Complete-Scenario 'one store and a multi-select category filter'

        Clear-Filter $layout
        Set-Filter $layout 'Магазин' @('Астана', 'Павлодар')
        Set-Filter $layout $itemHeader 'Чай'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-InlineHidden $layout
        Assert-Total $layout $layout.Grand $visibleTotal 4000 $teaIdle @('^2[,.]75\s*шт$')
        Complete-Scenario 'same SKU across two stores, subtotal captions hidden'

        Clear-Filter $layout
        $quantityHeader = if ($layout.Fields.ContainsKey($salesQty)) { $salesQty } else { $mainQty }
        Set-Filter $layout $quantityHeader '>3'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        if (-not $layout.Sheet.Rows.Item($aCoffee).EntireRow.Hidden) {
            Assert-Total $layout $aCoffee $categoryTotal 12000 $coffeeIdle @($kg)
        }
        if (-not $layout.Sheet.Rows.Item($aStore).EntireRow.Hidden) {
            Assert-Total $layout $aStore $storeTotal 12000 $coffeeIdle @($kg)
        }
        foreach ($noProducts in @($aTea, $bTea, $bStore)) {
            if (-not $layout.Sheet.Rows.Item($noProducts).EntireRow.Hidden) {
                $scope = if ($noProducts -eq $bStore) { $storeTotal } else { $categoryTotal }
                Assert-Total $layout $noProducts $scope '^$' 'Нет позиций' @('^$')
            }
        }
        Assert-Total $layout $layout.Grand $visibleTotal 12000 $coffeeIdle @('^3[,.]5\s*кг$')
        Complete-Scenario 'numeric sales filter only counts product rows, regardless of subtotal visibility'

        Clear-Filter $layout
        Set-Filter $layout $itemHeader '='
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 0
        Assert-InlineHidden $layout
        Assert-Total $layout $layout.Grand $visibleTotal '^$' 'Нет позиций' @('^$')
        Complete-Scenario 'only blank item rows visible; no products, money or quantities'

        Clear-Filter $layout
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 3
        Assert-Total $layout $layout.Grand $visibleTotal 16000 $allIdle @($kg, $pieces)
        Complete-Scenario 'clear filters restores all products and the original total'
    }
    Set-Filter $main $itemHeader 'Чай'
    Set-Filter $source 'Магазин' 'Астана'
    [void]$excel.CalculateFull()
    Assert-Total $main $main.Grand $visibleTotal 4000 $teaIdle @('^2[,.]75\s*шт$')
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
    Assert-ProductSales $main $ascending
    Assert-ProductSales $source $descending
    Complete-Scenario 'shared SKU and second-store filters still work after independent sorts' -BothSheets
}

function Test-EdgeFilters {
    $uncertified = 'ТБД не рассчитан'
    foreach ($layout in @($main, $source)) {
        Assert-ProductCount $layout 5
        Assert-Total $layout $layout.Grand $visibleTotal '^Частично:\s*15\s?987[,.]50\s*₸.*оценка$' $uncertified @('1[,.]75\s*шт')
        Complete-Scenario 'partial valuation with a signed estimated return and uncertified ТБД'

        Set-Filter $layout $itemHeader 'Возврат'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal '^-12[,.]50\s*₸.*оценка$' $uncertified @('^-1[,.]25\s*шт$')
        Complete-Scenario 'only the estimated negative return is visible'

        Set-Filter $layout $itemHeader 'Без стоимости'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal '^Не рассчитано$' $uncertified @('^0[,.]25\s*шт$')
        Complete-Scenario 'visible product has unknown money but known fractional quantity'
        Clear-Filter $layout
        [void]$excel.CalculateFull()
    }
}

function Test-ExactFilters {
    $partial = '^Частично:\s*9007199254740993[,.]98\s*₸$'
    foreach ($layout in @($main, $source)) {
        Assert-Total $layout $layout.Grand $visibleTotal $partial 'ТБД: 1 из 3 \(33[,.]33\s*%\)'
        Complete-Scenario 'unsafe exact fraction minus signed amount plus unknown cost'

        Set-Filter $layout $itemHeader 'Чай'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal -0.02 'ТБД: 1 из 1 \(100\s*%\)'
        Complete-Scenario 'exact-limb recalculation yields a sortable signed numeric cost'

        Set-Filter $layout $itemHeader 'Кофе'
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 1
        Assert-Total $layout $layout.Grand $visibleTotal '^9007199254740994[,.]00\s*₸$' 'ТБД: 0 из 1 \(0\s*%\)' @('^1[,.]53\s*кг$')
        Complete-Scenario 'unsafe fractional money rounds across the integer boundary and unsafe quantity to hundredths'

        Set-Filter $layout $itemHeader @('Кофе', 'Чай')
        [void]$excel.CalculateFull()
        Assert-ProductCount $layout 2
        Assert-Total $layout $layout.Grand $visibleTotal '^9007199254740993[,.]98\s*₸$' 'ТБД: 1 из 2 \(50\s*%\)'
        Complete-Scenario 'exact signed total without the partial marker when all visible costs are known'

        Clear-Filter $layout
        [void]$excel.CalculateFull()
        Assert-Total $layout $layout.Grand $visibleTotal $partial 'ТБД: 1 из 3 \(33[,.]33\s*%\)'
        Complete-Scenario 'clearing exact filters restores partial exact total'
    }
}

function Test-FractionDisplay {
    $sourceCoffee = (Get-ProductRows $source | Where-Object { $source.Sheet.Cells.Item($_, $source.Item).Value2 -ceq 'Кофе' })
    $mainCoffee = (Get-ProductRows $main | Where-Object { $main.Sheet.Cells.Item($_, $main.Item).Value2 -ceq 'Кофе' })
    $secondProduct = (Get-ProductRows $main | Where-Object { $main.Sheet.Cells.Item($_, $main.Store).Value2 -ceq 'Павлодар' })
    $mainValue = if ($main.Cost) { 12000.12678 } else { 1.53434235 }
    $mainField = if ($main.Cost) { $main.Cost } else { $main.Quantity }
    $mainPattern = if ($main.Cost) { '^12[\s.,]?000[,.]13\s*₸$' } else { '^1[,.]53$' }
    $qtyCell = $source.Sheet.Cells.Item($sourceCoffee, $source.Quantity)
    $costCell = $source.Sheet.Cells.Item($sourceCoffee, $source.Cost)
    $mainCell = $main.Sheet.Cells.Item($mainCoffee, $mainField)
    Assert-Equal $qtyCell.Value2 1.53434235 'unrounded sales quantity source'
    Assert-Pattern $qtyCell.Text '^1[,.]53$' 'sales quantity rounded only for display'
    Assert-Amount $costCell 12000.12678 'unrounded sales cost source'
    Assert-Pattern $costCell.Text '^12[\s.,]?000[,.]13\s*₸$' 'sales cost rounded only for display'
    Assert-Equal $mainCell.Value2 $mainValue 'unrounded calculation sales value'
    Assert-Pattern $mainCell.Text $mainPattern 'calculation sales rounded only for display'

    $day = $main.Sheet.Cells.Item($mainCoffee, $main.Fields['28.09.'])
    $dailyColumn = $day.EntireColumn
    Assert-Equal $dailyColumn.Hidden $true 'daily opening column stays collapsed by default'
    try {
        $dailyColumn.Hidden = $false
        $dailyExpected = if ($main.Cost) { 100.12678 } else { 1.53434235 }
        $dailyPattern = if ($main.Cost) { '^100[,.]13\s*₸$' } else { '^1[,.]53$' }
        Assert-Equal $day.Value2 $dailyExpected 'daily opening amount is not rounded in the workbook'
        Assert-Pattern $day.Text $dailyPattern 'expanded daily detail still displays at most two decimal places'
        $half = $main.Sheet.Cells.Item($secondProduct, $main.Fields['28.09.'])
        $halfPattern = if ($main.Cost) { '^100[,.]01\s*₸$' } else { '^100[,.]01$' }
        Assert-Equal $half.Value2 100.005 'the second product retains its exact half-cent boundary'
        Assert-Pattern $half.Text $halfPattern 'half-cent boundary displays rounded up, not as an integer'
    } finally { $dailyColumn.Hidden = $true }

    $units = @('1[,.]53\s*кг', '(?:^|· )2\s*шт$')
    $idle = 'ТБД: 1 из 3 \(33[,.]33\s*%\)'
    foreach ($layout in @($main, $source)) {
        Assert-Total $layout $layout.Grand $visibleTotal 16000.12678 $idle $units
        if ($layout.Cost) {
            Assert-Pattern $layout.Sheet.Cells.Item($layout.Grand, $layout.Cost).Text '^16[\s.,]?000[,.]13\s*₸$' 'sum remains numeric but displays currency to two decimal places'
        }
    }
    Complete-Scenario 'raw source, calculated sales, expanded daily detail and compact sum retain precision while display rounds' -BothSheets
}

$excel = $null
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
    $fixtures = @('turnover-compact', 'turnover-compact-uncertified', 'turnover-compact-network', 'turnover-compact-exact',
        'turnover-compact-fractions-quantity', 'turnover-compact-fractions-money')
    foreach ($fixture in $fixtures) {
        $file = Join-Path $fixturePath "$fixture.xlsx"
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing emitted fixture: $file" }
        $book = $excel.Workbooks.Open($file, 0, $true)
        try {
            Assert-Equal $book.Worksheets.Count 2 "$fixture worksheet count"
            $names = switch -Regex ($fixture) {
                '-exact$' { 'Кофе', 'Чай', 'Без стоимости' }
                '-(network|uncertified)$' { 'Кофе', 'Чай', 'Чай', 'Возврат', 'Без стоимости' }
                default { 'Кофе', 'Чай', 'Чай' }
            }
            [void]$excel.CalculateFull()
            $main = Read-Layout $book.Worksheets.Item(1) $names
            $source = Read-Layout $book.Worksheets.Item(2) $names
            Assert-Equal ([bool]$source.Quantity -and [bool]$source.Cost) $true 'sales sheet retains both original measures'
            $isMoney = $fixture -match '-(money|exact)$'
            Assert-Equal ([bool]$main.Cost) $isMoney 'money mode has the original sales cost header'
            Assert-Equal ([bool]$main.Quantity) (-not $isMoney) 'quantity mode has the original quantity sales header'
            $mainFooter = Read-Footer $main
            $sourceFooter = Read-Footer $source
            Assert-Equal $source.Sheet.Cells.Item($source.Footer + 1, $source.Cost).Value2 17001 "$fixture authoritative sales footer"
            switch -Regex ($fixture) {
                '^turnover-compact$' { Test-StandardFilters }
                '-exact$' { Test-ExactFilters }
                '-fractions-' { Test-FractionDisplay }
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
